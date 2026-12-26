//! PDFium is a large C++ program about to open a hostile file. Whoever takes control of it must gain nothing:
//! from here on the process can only compute, use memory, and read and write what is already open.
#[cfg(target_os = "linux")]
pub fn enter() -> Result<(), Box<dyn std::error::Error>> {
    use seccompiler::{BpfProgram, SeccompAction, SeccompFilter, apply_filter};

    const MEMORY: u64 = 768 << 20;
    let limit = libc::rlimit { rlim_cur: MEMORY, rlim_max: MEMORY };
    // Safety: plain system call with a valid pointer.
    if unsafe { libc::setrlimit(libc::RLIMIT_AS, &limit) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }

    let allowed = [
        libc::SYS_read, libc::SYS_write, libc::SYS_close, libc::SYS_lseek, libc::SYS_fstat,
        libc::SYS_mmap, libc::SYS_munmap, libc::SYS_mremap, libc::SYS_mprotect, libc::SYS_madvise, libc::SYS_brk,
        libc::SYS_futex, libc::SYS_sched_yield, libc::SYS_getrandom, libc::SYS_clock_gettime,
        libc::SYS_rt_sigaction, libc::SYS_rt_sigprocmask, libc::SYS_rt_sigreturn, libc::SYS_sigaltstack,
        libc::SYS_getpid, libc::SYS_gettid, libc::SYS_exit, libc::SYS_exit_group,
    ];
    let filter: BpfProgram = SeccompFilter::new(
        allowed.into_iter().map(|call| (call, vec![])).collect(),
        SeccompAction::Errno(libc::EPERM as u32), // PDFium looks for system fonts and must carry on without them
        SeccompAction::Allow,
        std::env::consts::ARCH.try_into()?,
    )?
    .try_into()?;
    Ok(apply_filter(&filter)?)
}

#[cfg(not(target_os = "linux"))]
pub fn enter() -> Result<(), Box<dyn std::error::Error>> {
    Err("hostile files are only opened on Linux, where the reader can be locked in".into())
}
