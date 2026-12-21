use semver::Version;
use std::{env, error::Error, path::Path, process::Command};

const RELEASES: &str = "https://github.com/ivanusong/web-editor-cli/releases";
const MISE_TOOL: &str = "github:ivanusong/web-editor-cli";

fn latest() -> Result<Version, Box<dyn Error>> {
    // GitHub redirects /latest to /tag/vX.Y.Z. Don't fetch the release page.
    let out = Command::new("curl")
        .args([
            "-q",
            "-fsSI",
            "--max-time",
            "15",
            "-o",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
            "-w",
            "%{redirect_url}",
        ])
        .arg(format!("{RELEASES}/latest"))
        .output()
        .map_err(|err| format!("cannot run curl: {err}"))?;
    if !out.status.success() {
        return Err(format!(
            "release lookup failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )
        .into());
    }
    let url = std::str::from_utf8(&out.stdout)?;
    let tag = url
        .strip_prefix(&format!("{RELEASES}/tag/v"))
        .ok_or("unexpected GitHub release redirect")?;
    Ok(Version::parse(tag)?)
}

fn needs_update(current: &str, latest: &Version) -> Result<bool, semver::Error> {
    // git describe adds -N-gSHA[-dirty] to builds ahead of a release.
    let mut version = Version::parse(current.trim_start_matches('v'))?;
    if version.pre.as_str() == "dirty" || version.pre.as_str().contains("-g") {
        version.pre = semver::Prerelease::EMPTY;
    }
    Ok(version.cmp_precedence(latest).is_lt())
}

fn installer(exe: &Path, latest: &Version) -> Result<Command, Box<dyn Error>> {
    let mut cmd;
    if exe.ancestors().any(|p| p.ends_with("Cellar/wedit")) {
        cmd = Command::new("brew");
        cmd.args(["upgrade", "wedit"]);
    } else if exe.ancestors().any(|p| {
        p.ends_with("mise/installs")
            || env::var_os("MISE_DATA_DIR").is_some_and(|d| p == Path::new(&d).join("installs"))
    }) {
        cmd = Command::new("mise");
        cmd.args(["upgrade", MISE_TOOL]);
    } else {
        if exe.file_name().is_none_or(|name| name != "wedit") {
            return Err("renamed binary, please update manually".into());
        }
        cmd = Command::new("sh");
        cmd.args(["-c", include_str!("../scripts/install.sh")])
            .env("WEDIT_INSTALL_DIR", exe.parent().unwrap())
            .env("WEDIT_VERSION", latest.to_string());
    }
    Ok(cmd)
}

pub fn run(check: bool) -> Result<(), Box<dyn Error>> {
    let latest = latest()?;
    let current = super::VERSION;
    if !needs_update(current, &latest)? {
        println!("wedit {current} is up to date (latest release: {latest}).");
        return Ok(());
    }
    println!("Update available: wedit {current} -> {latest}");
    if check {
        return Ok(());
    }
    if !cfg!(any(target_os = "linux", target_os = "macos")) {
        println!("Download the update manually from {RELEASES}/tag/v{latest}");
        return Ok(());
    }
    let mut cmd = installer(&env::current_exe()?, &latest)?;
    let status = cmd
        .status()
        .map_err(|err| format!("cannot run {:?}: {err}", cmd.get_program()))?;
    if !status.success() {
        return Err(format!("{:?} exited with {status}", cmd.get_program()).into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_equal_and_newer_builds() {
        let release = Version::parse("0.5.10").unwrap();
        for current in ["0.5.10", "0.5.10-1-gabc-dirty", "0.6.0"] {
            assert!(!needs_update(current, &release).unwrap());
        }
        assert!(needs_update("0.5.9", &release).unwrap());
        assert!(needs_update("0.5.10-rc.1", &release).unwrap());
        assert!(needs_update("unknown", &release).is_err());
    }

    #[test]
    fn routes_by_install_location() {
        let command = |path: &str| installer(Path::new(path), &Version::new(1, 2, 3)).unwrap();
        let brew = command("/opt/homebrew/Cellar/wedit/1.0/bin/wedit");
        assert_eq!(brew.get_program(), "brew");
        let mise = command("/home/user/.local/share/mise/installs/tool/1.0/wedit");
        assert_eq!(mise.get_program(), "mise");
        assert_eq!(mise.get_args().last().unwrap(), MISE_TOOL);
        let sh = command("/custom/bin/wedit");
        assert_eq!(sh.get_program(), "sh");
        assert!(sh
            .get_envs()
            .any(|(k, v)| k == "WEDIT_INSTALL_DIR" && v.unwrap() == "/custom/bin"));
    }
}
