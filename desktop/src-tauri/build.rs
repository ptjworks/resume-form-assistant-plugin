fn main() {
    println!("cargo:rerun-if-env-changed=RESUME_USAGE_METRICS_READY");
    println!("cargo:rerun-if-env-changed=RESUME_USAGE_METRICS_ENDPOINT");
    println!("cargo:rerun-if-env-changed=RESUME_USAGE_METRICS_RELEASE_BUILD");
    println!("cargo:rerun-if-env-changed=CI");
    println!("cargo:rerun-if-env-changed=RESUME_USAGE_METRICS_ACCEPTANCE_BUILD");
    // Reuse the release contract's exact policy approval and document-hash
    // check. Only the resulting boolean is embedded in the native executable.
    // A missing node runtime or unapproved/inconsistent document fails closed.
    for path in [
        "../../docs/platform-policy-review.json",
        "../../docs/user-agreement.md",
        "../../docs/privacy-policy.md",
        "../../docs/overseas-data-notice.md",
        "../../docs/community-rules.md",
        "../scripts/check-desktop-release.js",
    ] {
        println!("cargo:rerun-if-changed={path}");
    }
    let approved = std::process::Command::new("node")
        .args([
            "../scripts/check-desktop-release.js",
            "--require-policy-approval",
        ])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success());
    println!(
        "cargo:rustc-env=RESUME_PLATFORM_POLICY_APPROVED={}",
        if approved { "1" } else { "0" }
    );
    tauri_build::build()
}
