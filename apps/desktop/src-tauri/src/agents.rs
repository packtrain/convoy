use std::io::Read;
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

pub struct AgentSpec {
    pub kind: &'static str,
    pub bin: &'static str,
    pub version_cmd: &'static str,
    pub install_cmd: &'static str,
}

static AGENT_CATALOG: [AgentSpec; 4] = [
    AgentSpec {
        kind: "claude-code",
        bin: "claude",
        version_cmd: "claude --version",
        install_cmd: "npm install -g @anthropic-ai/claude-code",
    },
    AgentSpec {
        kind: "codex",
        bin: "codex",
        version_cmd: "codex --version",
        install_cmd: "npm install -g @openai/codex",
    },
    AgentSpec {
        kind: "opencode",
        bin: "opencode",
        version_cmd: "opencode --version",
        install_cmd: "curl -fsSL https://opencode.ai/install | bash",
    },
    AgentSpec {
        kind: "cursor",
        bin: "cursor-agent",
        version_cmd: "cursor-agent --version",
        install_cmd: "curl https://cursor.com/install -fsS | bash",
    },
];

// GUI apps on macOS inherit a minimal PATH (no /opt/homebrew/bin, no nvm),
// so every external command runs through the user's login shell to pick up
// their real environment.
pub fn login_shell() -> String {
    std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string())
}

pub fn run_login_shell(cmd: &str) -> std::io::Result<Output> {
    run_captured(
        Command::new(login_shell()).args(["-lc", cmd]),
        Duration::from_secs(10),
        false,
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub kind: String,
    pub installed: bool,
    pub version: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub ok: bool,
    pub error: Option<String>,
}

fn looks_like_version(token: &str) -> bool {
    let t = token.trim_start_matches('v');
    t.chars().next().is_some_and(|c| c.is_ascii_digit()) && t.contains('.')
}

fn parse_version(stdout: &str) -> Option<String> {
    let first_line = stdout.lines().next()?.trim();
    if first_line.is_empty() {
        return None;
    }
    let token = first_line
        .split_whitespace()
        .rev()
        .find(|t| looks_like_version(t))
        .unwrap_or(first_line);
    Some(token.to_string())
}

fn detect_one(spec: &AgentSpec) -> AgentStatus {
    let installed = run_login_shell(&format!("command -v {}", spec.bin))
        .map(|o| o.status.success())
        .unwrap_or(false);
    let version = if installed {
        run_login_shell(spec.version_cmd)
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| parse_version(&String::from_utf8_lossy(&o.stdout)))
    } else {
        None
    };
    AgentStatus {
        kind: spec.kind.to_string(),
        installed,
        version,
    }
}

#[tauri::command]
pub async fn detect_agents() -> Vec<AgentStatus> {
    let handles: Vec<_> = AGENT_CATALOG
        .iter()
        .map(|spec| tauri::async_runtime::spawn_blocking(move || detect_one(spec)))
        .collect();
    let mut statuses = Vec::with_capacity(handles.len());
    for handle in handles {
        if let Ok(status) = handle.await {
            statuses.push(status);
        }
    }
    statuses
}

const INSTALL_TIMEOUT: Duration = Duration::from_secs(5 * 60);

fn tail(s: &str, max_bytes: usize) -> String {
    let trimmed = s.trim();
    if trimmed.len() <= max_bytes {
        return trimmed.to_string();
    }
    let mut start = trimmed.len() - max_bytes;
    while !trimmed.is_char_boundary(start) {
        start += 1;
    }
    trimmed[start..].to_string()
}

fn run_captured(
    command: &mut Command,
    timeout: Duration,
    keep_tail: bool,
) -> std::io::Result<Output> {
    capture(command, timeout, keep_tail, None)
}

pub fn capture(command: &mut Command, timeout: Duration, keep_tail: bool, input: Option<Vec<u8>>) -> std::io::Result<Output> {
    let stdout_limit = if input.is_some() { 512 * 1024 } else { 4096 };
    let mut child = command
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .spawn()?;
    if let (Some(mut stdin), Some(bytes)) = (child.stdin.take(), input) {
        std::thread::spawn(move || { let _ = std::io::Write::write_all(&mut stdin, &bytes); });
    }
    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let mut pipes = [stdout.as_raw_fd(), stderr.as_raw_fd()].map(|fd| libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    });
    let readers: [&mut dyn Read; 2] = [&mut stdout, &mut stderr];
    let mut buffer = [0; 4096];
    let mut captured = [Vec::new(), Vec::new()];
    let deadline = Instant::now() + timeout;
    let mut exited = None;
    let mut remaining_reads = 256;
    let status = loop {
        if exited.is_none() {
            exited = child.try_wait()?;
            if exited.is_none() && Instant::now() >= deadline {
                unsafe {
                    libc::kill(-(child.id() as i32), libc::SIGKILL);
                }
                let _ = child.wait();
                return Err(std::io::ErrorKind::TimedOut.into());
            }
        }
        let wait_ms = if exited.is_some() { 0 } else { 100 };
        let ready = unsafe { libc::poll(pipes.as_mut_ptr(), pipes.len() as _, wait_ms) };
        if let Some(status) = exited {
            if ready <= 0 || remaining_reads == 0 {
                break status;
            }
            remaining_reads -= 1;
        }
        if ready <= 0 {
            continue;
        }
        for (index, pipe) in pipes.iter_mut().enumerate() {
            if pipe.revents == 0 {
                continue;
            }
            let size = match readers[index].read(&mut buffer) {
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) | Ok(0) => {
                    pipe.fd = -1;
                    continue;
                }
                Ok(size) => size,
            };
            let bytes = &mut captured[index];
            let limit = if index == 0 { stdout_limit } else { buffer.len() };
            if keep_tail {
                bytes.drain(..(bytes.len() + size).saturating_sub(limit));
            }
            bytes.extend_from_slice(&buffer[..size.min(limit - bytes.len())]);
        }
    };
    let [stdout, stderr] = captured;
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

// A pipe must keep draining after the cap.
#[test]
fn installer_retains_only_a_bounded_tail() {
    let mut command = Command::new("/bin/sh");
    command.args([
        "-c",
        "printf '1.0\\n'; head -c 1048576 /dev/zero; printf 'last error'",
    ]);
    let timeout = Duration::from_secs(5);
    let output = run_captured(&mut command, timeout, true).unwrap();
    assert!(output.stdout.ends_with(b"last error"));
    assert_eq!(output.stdout.len(), 4096);
    let probe = run_captured(&mut command, timeout, false).unwrap();
    assert_eq!(probe.stdout.len(), 4096);
    assert!(probe.stdout.starts_with(b"1.0"));
    let response = capture(&mut command, timeout, true, Some(vec![])).unwrap();
    assert!(response.stdout.len() > 4096);
    assert!(response.stdout.ends_with(b"last error"));
}

// The bounded-tail case closes its pipes on exit. This shell leaves a writer behind.
#[test]
fn probe_does_not_wait_on_inherited_pipes() {
    let start = Instant::now();
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "sleep 2 & printf 1.0"]);
    let probe = run_captured(&mut command, Duration::from_secs(5), false).unwrap();
    assert_eq!(probe.stdout, b"1.0");
    assert!(start.elapsed() < Duration::from_secs(1));
}

fn run_install(cmd: &'static str) -> InstallResult {
    let mut command = Command::new(login_shell());
    command.args(["-lc", cmd]);
    let Output {
        status,
        stdout,
        stderr,
    } = match run_captured(&mut command, INSTALL_TIMEOUT, true) {
        Ok(output) => output,
        Err(error) => {
            return InstallResult {
                ok: false,
                error: Some(error.to_string()),
            }
        }
    };
    if status.success() {
        return InstallResult {
            ok: true,
            error: None,
        };
    }
    let output = if stderr.iter().all(u8::is_ascii_whitespace) {
        stdout
    } else {
        stderr
    };
    InstallResult {
        ok: false,
        error: Some(tail(&String::from_utf8_lossy(&output), 500)),
    }
}

#[tauri::command]
pub async fn install_agent(kind: String) -> InstallResult {
    // Only fixed catalog command strings ever reach the shell; caller input
    // just selects a catalog entry and is never interpolated.
    let Some(spec) = AGENT_CATALOG.iter().find(|s| s.kind == kind) else {
        return InstallResult {
            ok: false,
            error: Some(format!("Unknown agent kind: {kind}")),
        };
    };
    let cmd = spec.install_cmd;
    tauri::async_runtime::spawn_blocking(move || run_install(cmd))
        .await
        .unwrap_or(InstallResult {
            ok: false,
            error: Some("Install task failed".to_string()),
        })
}
