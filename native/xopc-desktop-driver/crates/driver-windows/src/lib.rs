#[cfg(target_os = "windows")]
mod imp;

#[cfg(target_os = "windows")]
pub use imp::WindowsBackend;

#[cfg(not(target_os = "windows"))]
pub struct WindowsBackend;
