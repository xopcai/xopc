#[cfg(target_os = "macos")]
mod imp;

#[cfg(target_os = "macos")]
pub use imp::MacOsBackend;

#[cfg(not(target_os = "macos"))]
pub struct MacOsBackend;
