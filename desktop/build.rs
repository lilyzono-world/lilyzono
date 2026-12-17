fn main() {
    #[cfg(all(windows, target_env = "msvc"))]
    {
        println!("cargo:rerun-if-changed=Lilyzono.ico");
        tauri_winres::WindowsResource::new()
            .set_icon("Lilyzono.ico")
            .set("ProductName", "Lilyzono")
            .set("FileDescription", "Lilyzono Studio")
            .set("OriginalFilename", "Lilyzono.exe")
            .compile()
            .expect("embed the Windows icon and version information");
    }
}
