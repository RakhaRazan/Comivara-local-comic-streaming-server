#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <windows.h>
#include <shellapi.h>

#include "tray/tray_host.hpp"

#include <qrcodegen.hpp>

#include <algorithm>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "utils/string_utils.hpp"

#ifndef IDI_ICON1
#define IDI_ICON1 101
#endif

namespace koma::tray {

namespace {

constexpr UINT kWmTrayIcon = WM_APP + 1;
constexpr UINT kTrayIconId = 1001;

constexpr UINT kCmdShowQr = 2001;
constexpr UINT kCmdCopyLanUrl = 2002;
constexpr UINT kCmdCopyOpdsUrl = 2003;
constexpr UINT kCmdOpenBrowser = 2004;
constexpr UINT kCmdStartWithWindows = 2005;
constexpr UINT kCmdExit = 2006;

constexpr const wchar_t* kTrayWndClass = L"ComivaraTrayHostWindow";
constexpr const wchar_t* kQrWndClass = L"ComivaraQrPopupWindow";
constexpr const wchar_t* kRunRegKey = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
constexpr const wchar_t* kRunValueName = L"Comivara";

bool is_virtual_adapter_name(const std::wstring& desc) {
    const std::wstring low = to_lower_wide(desc);
    return low.find(L"virtual") != std::wstring::npos ||
           low.find(L"vmware") != std::wstring::npos ||
           low.find(L"vbox") != std::wstring::npos ||
           low.find(L"hyper-v") != std::wstring::npos ||
           low.find(L"vethernet") != std::wstring::npos ||
           low.find(L"wsl") != std::wstring::npos ||
           low.find(L"tailscale") != std::wstring::npos ||
           low.find(L"zerotier") != std::wstring::npos ||
           low.find(L"loopback") != std::wstring::npos;
}

int score_ipv4(const std::string& ip, DWORD if_type, const std::wstring& desc) {
    if (ip.empty() || ip.rfind("127.", 0) == 0 || ip.rfind("169.254.", 0) == 0) {
        return -1;
    }
    int score = 10;
    if (if_type == IF_TYPE_IEEE80211 || if_type == IF_TYPE_ETHERNET_CSMACD) {
        score += 30;
    }
    if (ip.rfind("192.168.", 0) == 0) {
        score += 40;
    } else if (ip.rfind("10.", 0) == 0) {
        score += 30;
    } else if (ip.rfind("172.", 0) == 0) {
        score += 20;
    }
    if (is_virtual_adapter_name(desc)) {
        score -= 35;
    }
    return score;
}

struct QrPaintData {
    std::string lan_url;
    std::string opds_url;
    int qr_size = 0;
    std::vector<uint8_t> modules;
};

} // namespace

std::string detect_lan_ipv4() {
    ULONG buf_len = 16384;
    std::vector<uint8_t> buffer(buf_len);
    const ULONG flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;

    ULONG ret = GetAdaptersAddresses(AF_INET, flags, nullptr,
                                     reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data()), &buf_len);
    if (ret == ERROR_BUFFER_OVERFLOW) {
        buffer.resize(buf_len);
        ret = GetAdaptersAddresses(AF_INET, flags, nullptr,
                                   reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data()), &buf_len);
    }
    if (ret != NO_ERROR) {
        return "127.0.0.1";
    }

    std::string best_ip;
    int best_score = -1;

    for (auto* adapter = reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data());
         adapter != nullptr;
         adapter = adapter->Next) {
        if (adapter->OperStatus != IfOperStatusUp) continue;
        if (adapter->IfType == IF_TYPE_SOFTWARE_LOOPBACK) continue;

        const std::wstring desc = adapter->Description ? std::wstring(adapter->Description) : L"";
        for (auto* ua = adapter->FirstUnicastAddress; ua != nullptr; ua = ua->Next) {
            if (!ua->Address.lpSockaddr || ua->Address.lpSockaddr->sa_family != AF_INET) continue;
            auto* sin = reinterpret_cast<sockaddr_in*>(ua->Address.lpSockaddr);
            char ip_buf[INET_ADDRSTRLEN]{};
            if (!inet_ntop(AF_INET, &(sin->sin_addr), ip_buf, sizeof(ip_buf))) continue;

            const std::string ip(ip_buf);
            const int sc = score_ipv4(ip, adapter->IfType, desc);
            if (sc > best_score) {
                best_score = sc;
                best_ip = ip;
            }
        }
    }

    return best_ip.empty() ? "127.0.0.1" : best_ip;
}

bool is_start_with_windows_enabled() {
    HKEY hkey = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, kRunRegKey, 0, KEY_READ, &hkey) != ERROR_SUCCESS) {
        return false;
    }
    DWORD type = 0;
    DWORD size = 0;
    const LONG rc = RegQueryValueExW(hkey, kRunValueName, nullptr, &type, nullptr, &size);
    RegCloseKey(hkey);
    return rc == ERROR_SUCCESS && (type == REG_SZ || type == REG_EXPAND_SZ) && size > sizeof(wchar_t);
}

bool set_start_with_windows_enabled(bool enable, const std::wstring& exe_path) {
    HKEY hkey = nullptr;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, kRunRegKey, 0, nullptr, 0,
                        KEY_SET_VALUE, nullptr, &hkey, nullptr) != ERROR_SUCCESS) {
        return false;
    }
    LONG rc = ERROR_SUCCESS;
    if (enable) {
        const std::wstring cmd = L"\"" + exe_path + L"\"";
        const DWORD bytes = static_cast<DWORD>((cmd.size() + 1) * sizeof(wchar_t));
        rc = RegSetValueExW(hkey, kRunValueName, 0, REG_SZ,
                            reinterpret_cast<const BYTE*>(cmd.c_str()), bytes);
    } else {
        rc = RegDeleteValueW(hkey, kRunValueName);
        if (rc == ERROR_FILE_NOT_FOUND) rc = ERROR_SUCCESS;
    }
    RegCloseKey(hkey);
    return rc == ERROR_SUCCESS;
}

TrayHost::TrayHost(TrayConfig cfg) : cfg_(std::move(cfg)) {}

TrayHost::~TrayHost() {
    if (qr_hwnd_) {
        DestroyWindow(qr_hwnd_);
        qr_hwnd_ = nullptr;
    }
    remove_tray_icon();
    if (tray_hwnd_) {
        DestroyWindow(tray_hwnd_);
        tray_hwnd_ = nullptr;
    }
    if (owns_icon_ && tray_icon_) {
        DestroyIcon(tray_icon_);
        tray_icon_ = nullptr;
    }
}

int TrayHost::run() {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = &TrayHost::tray_wnd_proc;
    wc.hInstance = cfg_.hinstance;
    wc.lpszClassName = kTrayWndClass;
    RegisterClassExW(&wc);

    WNDCLASSEXW qwc{};
    qwc.cbSize = sizeof(qwc);
    qwc.lpfnWndProc = &TrayHost::qr_wnd_proc;
    qwc.hInstance = cfg_.hinstance;
    qwc.hIcon = static_cast<HICON>(LoadImageW(
        cfg_.hinstance, MAKEINTRESOURCEW(IDI_ICON1), IMAGE_ICON,
        GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), LR_DEFAULTCOLOR));
    qwc.hIconSm = static_cast<HICON>(LoadImageW(
        cfg_.hinstance, MAKEINTRESOURCEW(IDI_ICON1), IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR));
    qwc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    qwc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
    qwc.lpszClassName = kQrWndClass;
    RegisterClassExW(&qwc);

    tray_hwnd_ = CreateWindowExW(
        0, kTrayWndClass, L"Comivara", 0,
        0, 0, 0, 0, HWND_MESSAGE, nullptr, cfg_.hinstance, this);
    if (!tray_hwnd_) {
        return 1;
    }

    tray_icon_ = static_cast<HICON>(LoadImageW(
        cfg_.hinstance, MAKEINTRESOURCEW(IDI_ICON1), IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR));
    if (tray_icon_) {
        owns_icon_ = true;
    } else {
        tray_icon_ = LoadIconW(nullptr, IDI_APPLICATION);
        owns_icon_ = false;
    }

    NOTIFYICONDATAW nid{};
    nid.cbSize = sizeof(nid);
    nid.hWnd = tray_hwnd_;
    nid.uID = kTrayIconId;
    nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    nid.uCallbackMessage = kWmTrayIcon;
    nid.hIcon = tray_icon_;
    const std::wstring tip = utf8_to_wide("Comivara — " + cfg_.lan_url);
    wcsncpy_s(nid.szTip, tip.c_str(), _TRUNCATE);
    icon_added_ = Shell_NotifyIconW(NIM_ADD, &nid) != FALSE;

    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    remove_tray_icon();
    return static_cast<int>(msg.wParam);
}

void TrayHost::remove_tray_icon() {
    if (icon_added_ && tray_hwnd_) {
        NOTIFYICONDATAW nid{};
        nid.cbSize = sizeof(nid);
        nid.hWnd = tray_hwnd_;
        nid.uID = kTrayIconId;
        Shell_NotifyIconW(NIM_DELETE, &nid);
        icon_added_ = false;
    }
}

void TrayHost::show_context_menu() {
    HMENU menu = CreatePopupMenu();
    if (!menu) return;

    AppendMenuW(menu, MF_STRING, kCmdShowQr, L"Show QR Code");
    AppendMenuW(menu, MF_STRING, kCmdCopyLanUrl, L"Copy LAN URL");
    AppendMenuW(menu, MF_STRING, kCmdCopyOpdsUrl, L"Copy OPDS URL");
    AppendMenuW(menu, MF_STRING, kCmdOpenBrowser, L"Open in Browser");
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
    const UINT startup_flags = MF_STRING | (is_start_with_windows_enabled() ? MF_CHECKED : MF_UNCHECKED);
    AppendMenuW(menu, startup_flags, kCmdStartWithWindows, L"Start with Windows");
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(menu, MF_STRING, kCmdExit, L"Exit");

    POINT pt{};
    GetCursorPos(&pt);
    SetForegroundWindow(tray_hwnd_);
    TrackPopupMenu(menu, TPM_RIGHTBUTTON | TPM_BOTTOMALIGN, pt.x, pt.y, 0, tray_hwnd_, nullptr);
    PostMessageW(tray_hwnd_, WM_NULL, 0, 0);
    DestroyMenu(menu);
}

void TrayHost::show_qr_popup() {
    if (qr_hwnd_ && IsWindow(qr_hwnd_)) {
        ShowWindow(qr_hwnd_, SW_SHOWNORMAL);
        SetForegroundWindow(qr_hwnd_);
        return;
    }

    auto* data = new QrPaintData();
    data->lan_url = cfg_.lan_url;
    data->opds_url = cfg_.opds_url;
    try {
        const auto qr = qrcodegen::QrCode::encodeText(cfg_.lan_url.c_str(), qrcodegen::QrCode::Ecc::MEDIUM);
        data->qr_size = qr.getSize();
        data->modules.resize(static_cast<size_t>(data->qr_size) * static_cast<size_t>(data->qr_size), 0);
        for (int y = 0; y < data->qr_size; ++y) {
            for (int x = 0; x < data->qr_size; ++x) {
                data->modules[static_cast<size_t>(y) * data->qr_size + x] = qr.getModule(x, y) ? 1 : 0;
            }
        }
    } catch (...) {
        data->qr_size = 0;
    }

    const int win_w = 360;
    const int win_h = 430;
    const int screen_w = GetSystemMetrics(SM_CXSCREEN);
    const int screen_h = GetSystemMetrics(SM_CYSCREEN);
    const int x = (screen_w - win_w) / 2;
    const int y = (screen_h - win_h) / 2;

    qr_hwnd_ = CreateWindowExW(
        WS_EX_TOPMOST,
        kQrWndClass,
        L"Comivara — Scan QR Code",
        WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU,
        x, y, win_w, win_h,
        nullptr, nullptr, cfg_.hinstance, data);

    if (qr_hwnd_) {
        ShowWindow(qr_hwnd_, SW_SHOWNORMAL);
        UpdateWindow(qr_hwnd_);
        SetForegroundWindow(qr_hwnd_);
    } else {
        delete data;
    }
}

void TrayHost::copy_text_to_clipboard(const std::string& utf8_text) {
    const std::wstring wide = utf8_to_wide(utf8_text);
    if (!OpenClipboard(tray_hwnd_)) return;
    EmptyClipboard();
    const size_t bytes = (wide.size() + 1) * sizeof(wchar_t);
    HGLOBAL hmem = GlobalAlloc(GMEM_MOVEABLE, bytes);
    if (hmem) {
        void* dst = GlobalLock(hmem);
        if (dst) {
            std::memcpy(dst, wide.c_str(), bytes);
            GlobalUnlock(hmem);
            SetClipboardData(CF_UNICODETEXT, hmem);
        } else {
            GlobalFree(hmem);
        }
    }
    CloseClipboard();
}

void TrayHost::open_in_browser(const std::string& url) {
    const std::wstring wurl = utf8_to_wide(url);
    ShellExecuteW(nullptr, L"open", wurl.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

LRESULT CALLBACK TrayHost::tray_wnd_proc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    TrayHost* self = reinterpret_cast<TrayHost*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (msg == WM_NCCREATE) {
        auto* cs = reinterpret_cast<CREATESTRUCTW*>(lParam);
        self = reinterpret_cast<TrayHost*>(cs->lpCreateParams);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
        return TRUE;
    }

    if (!self) {
        return DefWindowProcW(hwnd, msg, wParam, lParam);
    }

    if (msg == kWmTrayIcon) {
        if (lParam == WM_RBUTTONUP || lParam == WM_CONTEXTMENU) {
            self->show_context_menu();
            return 0;
        }
        if (lParam == WM_LBUTTONDBLCLK) {
            self->open_in_browser(self->cfg_.lan_url);
            return 0;
        }
    } else if (msg == WM_COMMAND) {
        switch (LOWORD(wParam)) {
            case kCmdShowQr:
                self->show_qr_popup();
                return 0;
            case kCmdCopyLanUrl:
                self->copy_text_to_clipboard(self->cfg_.lan_url);
                return 0;
            case kCmdCopyOpdsUrl:
                self->copy_text_to_clipboard(self->cfg_.opds_url);
                return 0;
            case kCmdOpenBrowser:
                self->open_in_browser(self->cfg_.lan_url);
                return 0;
            case kCmdStartWithWindows: {
                const bool currently = is_start_with_windows_enabled();
                set_start_with_windows_enabled(!currently, self->cfg_.exe_path);
                return 0;
            }
            case kCmdExit:
                self->remove_tray_icon();
                PostQuitMessage(0);
                return 0;
            default:
                break;
        }
    } else if (msg == WM_DESTROY) {
        self->remove_tray_icon();
        PostQuitMessage(0);
        return 0;
    }

    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

LRESULT CALLBACK TrayHost::qr_wnd_proc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    auto* data = reinterpret_cast<QrPaintData*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (msg == WM_NCCREATE) {
        auto* cs = reinterpret_cast<CREATESTRUCTW*>(lParam);
        data = reinterpret_cast<QrPaintData*>(cs->lpCreateParams);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(data));
        return TRUE;
    }

    if (msg == WM_PAINT && data) {
        PAINTSTRUCT ps{};
        HDC hdc = BeginPaint(hwnd, &ps);
        RECT rc{};
        GetClientRect(hwnd, &rc);

        HBRUSH white = CreateSolidBrush(RGB(255, 255, 255));
        HBRUSH black = CreateSolidBrush(RGB(18, 18, 22));
        FillRect(hdc, &rc, white);

        const int cw = rc.right - rc.left;
        const int qr_area = 260;
        const int top_pad = 24;

        if (data->qr_size > 0) {
            const int quiet = 4;
            const int total_mods = data->qr_size + quiet * 2;
            const int scale = std::max(2, qr_area / total_mods);
            const int draw_px = total_mods * scale;
            const int origin_x = (cw - draw_px) / 2;
            const int origin_y = top_pad;

            for (int y = 0; y < data->qr_size; ++y) {
                for (int x = 0; x < data->qr_size; ++x) {
                    if (data->modules[static_cast<size_t>(y) * data->qr_size + x]) {
                        RECT cell{
                            origin_x + (x + quiet) * scale,
                            origin_y + (y + quiet) * scale,
                            origin_x + (x + quiet + 1) * scale,
                            origin_y + (y + quiet + 1) * scale
                        };
                        FillRect(hdc, &cell, black);
                    }
                }
            }
        }

        SetBkMode(hdc, TRANSPARENT);
        SetTextColor(hdc, RGB(24, 24, 32));
        HFONT font = CreateFontW(18, 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE,
                                 DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                 CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");
        HFONT sub_font = CreateFontW(14, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
                                     DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                     CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");

        HGDIOBJ old_font = SelectObject(hdc, font);
        RECT url_rc{12, top_pad + qr_area + 10, cw - 12, top_pad + qr_area + 36};
        const std::wstring w_lan = utf8_to_wide(data->lan_url);
        DrawTextW(hdc, w_lan.c_str(), -1, &url_rc, DT_CENTER | DT_SINGLELINE | DT_END_ELLIPSIS);

        SelectObject(hdc, sub_font);
        SetTextColor(hdc, RGB(96, 96, 112));
        RECT opds_rc{12, top_pad + qr_area + 38, cw - 12, top_pad + qr_area + 60};
        const std::wstring w_opds = utf8_to_wide("OPDS: " + data->opds_url);
        DrawTextW(hdc, w_opds.c_str(), -1, &opds_rc, DT_CENTER | DT_SINGLELINE | DT_END_ELLIPSIS);

        RECT hint_rc{12, top_pad + qr_area + 64, cw - 12, top_pad + qr_area + 88};
        DrawTextW(hdc, L"Scan on your phone or tablet on the same Wi-Fi", -1, &hint_rc, DT_CENTER | DT_SINGLELINE);

        SelectObject(hdc, old_font);
        DeleteObject(font);
        DeleteObject(sub_font);
        DeleteObject(white);
        DeleteObject(black);
        EndPaint(hwnd, &ps);
        return 0;
    }

    if (msg == WM_NCDESTROY) {
        delete data;
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
    }

    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

} // namespace koma::tray
