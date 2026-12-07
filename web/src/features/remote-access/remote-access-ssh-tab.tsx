import { SshCliSection } from '@/features/remote-access/ssh-cli-section';

export function RemoteAccessSshTab() {
  return <div className="flex flex-col gap-4"><SshCliSection embedded /></div>;
}
