use super::{stopped, Bridge, MAX_FRAME};
use std::{
    fs,
    io::{self, Read, Write},
    os::unix::net::{UnixListener, UnixStream},
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

fn instance() -> io::Result<String> {
    let instance = std::env::var("ANYBLOB_BRIDGE_INSTANCE").unwrap_or_else(|_| "default".into());
    if instance.is_empty()
        || instance.len() > 64
        || !instance
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid bridge instance.",
        ));
    }
    Ok(instance)
}

fn home() -> io::Result<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "The home folder is unavailable."))
}

fn socket_root() -> io::Result<PathBuf> {
    if let Some(path) = std::env::var_os("ANYBLOB_BRIDGE_ROOT").map(PathBuf::from) {
        if path.is_absolute() {
            return Ok(path);
        }
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "ANYBLOB_BRIDGE_ROOT must be absolute.",
        ));
    }
    #[cfg(target_os = "macos")]
    {
        Ok(home()?.join("Library/Application Support/BlobUI/Anyblob"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from) {
            if runtime.is_absolute() {
                return Ok(runtime.join("blobui-anyblob"));
            }
        }
        Ok(home()?.join(".local/share/blobui-anyblob"))
    }
}

pub fn socket_path() -> io::Result<PathBuf> {
    if let Some(path) = std::env::var_os("ANYBLOB_BRIDGE_SOCKET").map(PathBuf::from) {
        if path.is_absolute() {
            return Ok(path);
        }
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "ANYBLOB_BRIDGE_SOCKET must be absolute.",
        ));
    }
    Ok(socket_root()?.join(format!("bridge-{}.sock", instance()?)))
}

fn reject_linked_path(path: &Path) -> io::Result<()> {
    for part in path.ancestors() {
        match fs::symlink_metadata(part) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "Anyblob cannot use a linked bridge path.",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn prepare_root(path: &Path) -> io::Result<()> {
    let root = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid bridge path."))?;
    fs::create_dir_all(root)?;
    reject_linked_path(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(root, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

pub struct UnixBridgeListener {
    listener: UnixListener,
    path: PathBuf,
}

impl UnixBridgeListener {
    pub fn listen() -> io::Result<Self> {
        let path = socket_path()?;
        prepare_root(&path)?;
        if path.exists() {
            match UnixStream::connect(&path) {
                Ok(_) => {
                    return Err(io::Error::new(
                        io::ErrorKind::AddrInUse,
                        "The Anyblob bridge is already running.",
                    ));
                }
                Err(_) => {
                    let _ = fs::remove_file(&path);
                }
            }
        }
        let listener = UnixListener::bind(&path)?;
        listener.set_nonblocking(true)?;
        Ok(Self { listener, path })
    }

    pub fn accept(&self) -> io::Result<Option<UnixSocket>> {
        match self.listener.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(true)?;
                Ok(Some(UnixSocket(stream)))
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => Ok(None),
            Err(error) => Err(error),
        }
    }
}

impl Drop for UnixBridgeListener {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

pub struct UnixSocket(UnixStream);

impl UnixSocket {
    pub fn connect() -> io::Result<Self> {
        let stream = UnixStream::connect(socket_path()?)?;
        stream.set_nonblocking(true)?;
        Ok(Self(stream))
    }

    pub fn connect_wait(cancel: &AtomicBool, deadline: Instant) -> io::Result<Self> {
        let startup_deadline = deadline.min(Instant::now() + Duration::from_secs(2));
        loop {
            stopped(cancel, deadline)?;
            match Self::connect() {
                Ok(socket) => return Ok(socket),
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::NotFound
                            | io::ErrorKind::ConnectionRefused
                            | io::ErrorKind::NotConnected
                    ) && Instant::now() < startup_deadline =>
                {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(_) => {
                    return Err(io::Error::new(
                        io::ErrorKind::NotConnected,
                        "BlobUI is unavailable. Start BlobUI and enable Anyblob in Integrations > Anyblob.",
                    ));
                }
            }
        }
    }

    fn transfer(
        &self,
        bytes: &mut [u8],
        write: bool,
        cancel: &AtomicBool,
        deadline: Instant,
    ) -> io::Result<()> {
        let mut offset = 0;
        while offset < bytes.len() {
            stopped(cancel, deadline)?;
            let result = if write {
                (&self.0).write(&bytes[offset..])
            } else {
                (&self.0).read(&mut bytes[offset..])
            };
            match result {
                Ok(0) if !write => {
                    return Err(io::Error::new(
                        io::ErrorKind::BrokenPipe,
                        "Bridge disconnected.",
                    ));
                }
                Ok(count) => offset += count,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }
}

impl Bridge for UnixSocket {
    fn connected(&self) -> bool {
        matches!(self.0.take_error(), Ok(None))
    }

    fn send(&self, bytes: &[u8], cancel: &AtomicBool, deadline: Instant) -> io::Result<()> {
        if bytes.len() > MAX_FRAME {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Bridge response too large.",
            ));
        }
        self.transfer(
            &mut (bytes.len() as u32).to_le_bytes(),
            true,
            cancel,
            deadline,
        )?;
        self.transfer(&mut bytes.to_vec(), true, cancel, deadline)
    }

    fn receive(&self, cancel: &AtomicBool, deadline: Instant) -> io::Result<Vec<u8>> {
        let mut size = [0; 4];
        self.transfer(&mut size, false, cancel, deadline)?;
        let size = u32::from_le_bytes(size) as usize;
        if size > MAX_FRAME {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Bridge frame too large.",
            ));
        }
        let mut data = vec![0; size];
        self.transfer(&mut data, false, cancel, deadline)?;
        Ok(data)
    }
}
