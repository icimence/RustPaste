fn main() {
    tauri_build::build();
    // Tauri attaches its Common Controls 6 manifest only to binary targets.
    // The separate WebView2 verification example links the same controls.
    if cfg!(feature = "ui-verification") && cfg!(target_env = "msvc") {
        let output = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        println!(
            "cargo:rustc-link-arg-examples={}",
            output.join("resource.lib").display()
        );
    }
}
