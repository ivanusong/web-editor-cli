use std::process::Command;

#[test]
fn read_only_rejects_missing_file_without_creating_it() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config.toml");
    std::fs::write(&config, "").unwrap();
    let missing = dir.path().join("missing.md");

    let output = Command::new(env!("CARGO_BIN_EXE_wedit"))
        .env("WEDIT_CONFIG", &config)
        .env("RUST_LOG", "warn")
        .args(["--read-only", "--no-open", "--host", "127.0.0.1", "-p", "0"])
        .arg(&missing)
        .output()
        .unwrap();

    assert!(!output.status.success(), "{output:?}");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("read-only"), "stderr: {stderr}");
    assert!(stderr.contains("missing.md"), "stderr: {stderr}");
    assert!(!missing.exists());
}
