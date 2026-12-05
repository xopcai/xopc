"""Host-side Docker compatibility; guest image and evaluators remain unchanged."""
import platform
import socket
import time


def available_port(start, used, socket_factory=socket.socket):
    for port in range(start, 65354):
        if port in used:
            continue
        try:
            with socket_factory(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.bind(("127.0.0.1", port))
            return port
        except OSError:
            continue
    raise RuntimeError("OSWORLD_NO_AVAILABLE_PORT")


def install_macos_docker_provider():
    if platform.system() != "Darwin":
        return "upstream"
    import psutil
    from docker.errors import NotFound
    import desktop_env.providers.docker.provider as module
    original = module.DockerProvider

    class MacDockerProvider(original):
        def _get_used_ports(self):
            try:
                return super()._get_used_ports()
            except psutil.AccessDenied:
                # macOS restricts system-wide socket enumeration. Reserve Docker
                # mappings and probe the host kernel instead of requiring sudo.
                ports = set()
                for container in self.client.containers.list():
                    for mappings in (container.attrs["NetworkSettings"]["Ports"] or {}).values():
                        ports.update(int(mapping["HostPort"]) for mapping in mappings or [])
                return ports

        def _get_available_port(self, start_port):
            return available_port(start_port, self._get_used_ports())

        def _create_container(self, **kwargs):
            # The official runtime and guest are x86; OrbStack can run the host
            # image in compatibility mode and QEMU then uses software emulation.
            kwargs["platform"] = "linux/amd64"
            kwargs["ports"] = {guest: ("127.0.0.1", host) for guest, host in kwargs["ports"].items()}
            return super()._create_container(**kwargs)

        def stop_emulator(self, *args, **kwargs):
            owned = self.container
            super().stop_emulator(*args, **kwargs)
            if owned is not None:
                try:
                    self.client.containers.get(owned.id)
                except NotFound:
                    return
                self.container = owned
                raise RuntimeError("OSWORLD_CLEANUP_UNCONFIRMED")

    module.DockerProvider = MacDockerProvider
    return "macos-port-probe-amd64-docker"


def install_attached_docker_provider(container_id):
    from docker.errors import NotFound
    import desktop_env.providers.docker.provider as module

    class AttachedDockerProvider(module.DockerProvider):
        def start_emulator(self, path_to_vm, headless, os_type):
            guest = self.client.containers.get(container_id)
            ports = guest.attrs["NetworkSettings"]["Ports"] or {}
            if not guest.attrs["State"]["Running"] or not guest.attrs["HostConfig"]["AutoRemove"]:
                raise RuntimeError("OSWORLD_ATTACHED_GUEST_UNAVAILABLE")
            self.server_port = self._loopback_port(ports, "5000/tcp", required=True)
            self.chromium_port = self._loopback_port(ports, "9222/tcp")
            self.container = guest

        @staticmethod
        def _loopback_port(ports, key, required=False):
            bindings = ports.get(key) or []
            if not bindings and not required:
                return 1
            if len(bindings) != 1 or bindings[0].get("HostIp") != "127.0.0.1":
                raise RuntimeError("OSWORLD_ATTACHED_GUEST_UNAVAILABLE")
            port = int(bindings[0]["HostPort"])
            if not 1 <= port <= 65535:
                raise RuntimeError("OSWORLD_ATTACHED_GUEST_UNAVAILABLE")
            return port

        def get_ip_address(self, path_to_vm):
            return f"127.0.0.1:{self.server_port}:{self.chromium_port}:1:1"

        def revert_to_snapshot(self, *args, **kwargs):
            raise RuntimeError("OSWORLD_ATTACHED_GUEST_CANNOT_RESET")

        def stop_emulator(self, *args, **kwargs):
            if self.container is None:
                return
            owned = self.container.id
            try:
                self.container.stop(timeout=12)
            except NotFound:
                pass
            for _ in range(30):
                try:
                    self.client.containers.get(owned)
                except NotFound:
                    self.container = None
                    return
                time.sleep(0.2)
            raise RuntimeError("OSWORLD_CLEANUP_UNCONFIRMED")

    module.DockerProvider = AttachedDockerProvider
    return "docker-attached-disposable"
