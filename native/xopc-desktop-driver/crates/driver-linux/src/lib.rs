#[cfg(target_os = "linux")]
mod imp;

#[cfg(target_os = "linux")]
pub use imp::LinuxBackend;

#[cfg(not(target_os = "linux"))]
pub struct LinuxBackend;
