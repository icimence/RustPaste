fn main() {
    tauri_build::build();
    // Tauri attaches Common Controls 6 to binary targets. Examples that
    // construct a Tauri app also import TaskDialogIndirect, even without
    // creating any windows (in particular the read-only feed verifier).
    if cfg!(target_os = "windows") && cfg!(target_env = "msvc") {
        let output = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        println!(
            "cargo:rustc-link-arg-examples={}",
            output.join("resource.lib").display()
        );
    }
}
