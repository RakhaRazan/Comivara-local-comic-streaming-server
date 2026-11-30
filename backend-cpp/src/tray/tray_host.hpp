#pragma once

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <string>

namespace koma::tray {

// Detects the active LAN IPv4 address using Win32 GetAdaptersAddresses.
// Falls back to "127.0.0.1" if no active non-loopback LAN adapter is found.
std::string detect_lan_ipv4();

// Manages HKCU\Software\Microsoft\Windows\CurrentVersion\Run -> "Comivara".
bool is_start_with_windows_enabled();
bool set_start_with_windows_enabled(bool enable, const std::wstring& exe_path);

struct TrayConfig {
    HINSTANCE hinstance = nullptr;
    std::string lan_url;
    std::string opds_url;
    std::wstring exe_path;
};

// Native Win32 System Tray icon (Shell_NotifyIconW) with context menu and GDI QR Code popup.
class TrayHost {
public:
    explicit TrayHost(TrayConfig cfg);
    ~TrayHost();

    TrayHost(const TrayHost&) = delete;
    TrayHost& operator=(const TrayHost&) = delete;

    // Creates hidden tray window, installs tray icon, and runs the Win32 message loop until Exit.
    int run();

private:
    static LRESULT CALLBACK tray_wnd_proc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
    static LRESULT CALLBACK qr_wnd_proc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);

    void show_context_menu();
    void show_qr_popup();
    void copy_text_to_clipboard(const std::string& utf8_text);
    void open_in_browser(const std::string& url);
    void remove_tray_icon();

    TrayConfig cfg_;
    HWND tray_hwnd_ = nullptr;
    HWND qr_hwnd_ = nullptr;
    HICON tray_icon_ = nullptr;
    bool owns_icon_ = false;
    bool icon_added_ = false;
};

} // namespace koma::tray
