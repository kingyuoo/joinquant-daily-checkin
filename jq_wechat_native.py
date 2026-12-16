# 微信 PC native 弹窗自动确认器
# 轮询检测两类微信弹窗并点击绿色按钮:
#   A) 进入微信登录确认框 (窗口约 296x388, 绿色按钮 @ y~0.76)
#   B) 第三方授权确认框   (窗口约 376x268, 允许/拒绝, 绿色允许 @ x~0.28,y~0.79)
# 用法: python jq_wechat_native.py once | watch <秒>
# 退出码: 0=成功/无需处理, 1=异常
import sys, time, ctypes
import win32gui, win32con
import pyautogui as pag

STATUS = r'C:\Users\Administrator\WorkBuddy\2026-10-08-20-46-15\jq_wechat_native_status.txt'


def log(s):
    print(time.strftime('%H:%M:%S'), s, flush=True)
    try:
        with open(STATUS, 'a', encoding='utf-8') as f:
            f.write(time.strftime('%H:%M:%S') + ' ' + s + '\n')
    except Exception:
        pass


def wechat_windows():
    res = []

    def cb(h, _):
        if win32gui.IsWindowVisible(h):
            t = win32gui.GetWindowText(h)
            if t and ('微信' in t or t.lower() in ('wechat', 'weixin')):
                x1, y1, x2, y2 = win32gui.GetWindowRect(h)
                # 排除最小化到屏幕外的隐藏窗
                if x1 < -1000 or y1 < -1000:
                    return
                res.append((h, t, (x1, y1, x2, y2)))
    win32gui.EnumWindows(cb, None)
    return res


def activate(h):
    try:
        win32gui.ShowWindow(h, win32con.SW_RESTORE)
        ctypes.windll.user32.AllowSetForegroundWindow(-1)
        win32gui.SetForegroundWindow(h)
        return True
    except Exception:
        return False


def classify(w, h):
    """返回 'enter' / 'auth' / None"""
    # 进入微信确认框: 宽 250-420, 高 320-450
    if 250 <= w <= 420 and 320 <= h <= 450:
        return 'enter'
    # 授权确认框: 宽 320-460, 高 200-330
    if 320 <= w <= 460 and 200 <= h <= 330:
        return 'auth'
    return None


def wechat_ready():
    """微信主界面是否已就绪: 存在大尺寸微信窗口(通常 800x900+)"""
    for h, t, r in wechat_windows():
        w, ht = r[2] - r[0], r[3] - r[1]
        if w >= 700 and ht >= 800:
            return True, h, r
    return False, None, None


def click_green(h, r, kind):
    x1, y1, x2, y2 = r
    w, ht = x2 - x1, y2 - y1
    activate(h)
    time.sleep(0.6)
    if kind == 'enter':
        # 绿色"进入微信"按钮: 居中, y≈0.76
        bx, by = x1 + w * 0.5, y1 + ht * 0.76
    else:  # auth
        # 绿色"允许"按钮: x≈0.28, y≈0.79
        bx, by = x1 + w * 0.28, y1 + ht * 0.79
    bx, by = int(bx), int(by)
    log(f'click {kind} green btn @ ({bx},{by}) win={r}')
    pag.click(bx, by)
    time.sleep(0.8)


def wait_enter_ready(timeout=20):
    """点完'进入微信'后, 等待主界面真正就绪; 若退回确认框则重试点击(最多2次)。
    返回 True=主界面就绪 / False=超时未进入。"""
    deadline = time.time() + timeout
    retries = 0
    while time.time() < deadline:
        ready, h, r = wechat_ready()
        if ready:
            log(f'wechat main UI ready hwnd={h} rect={r}')
            return True
        # 检查是否退回确认框 (进入中或进入失败)
        enters = [(h2, t2, r2) for h2, t2, r2 in wechat_windows()
                  if 250 <= r2[2]-r2[0] <= 420 and 320 <= r2[3]-r2[1] <= 450]
        if enters and retries < 2:
            retries += 1
            h2, t2, r2 = enters[0]
            log(f'enter popup still present, retry #{retries}: {r2}')
            click_green(h2, r2, 'enter')
        time.sleep(1)
    log('wechat main UI NOT ready after timeout')
    return False


def scan_once():
    """扫描并处理所有匹配的弹窗, 返回处理数量"""
    done = 0
    for h, t, r in wechat_windows():
        w, ht = r[2] - r[0], r[3] - r[1]
        kind = classify(w, ht)
        if kind:
            log(f'found {kind} popup: {r} ({w}x{ht})')
            click_green(h, r, kind)
            done += 1
    return done


def main():
    args = sys.argv[1:]
    try:
        if args and args[0] == 'watch':
            dur = int(args[1]) if len(args) > 1 else 60
            log(f'watch start {dur}s')
            end = time.time() + dur
            while time.time() < end:
                scan_once()
                time.sleep(0.5)
            log('watch end')
        elif args and args[0] == 'ready':
            # 供 JS 校验: 退出码 0=主界面已就绪, 1=未就绪
            ok, h, r = wechat_ready()
            log(f'ready check: {"yes" if ok else "no"} hwnd={h} rect={r}')
            return 0 if ok else 1
        else:
            n = scan_once()
            if n > 0:
                # 处理过"进入微信"弹窗 -> 必须等主界面真正就绪
                wait_enter_ready()
            log(f'once done, handled={n}')
        return 0
    except Exception as e:
        log('ERROR ' + str(e))
        return 1


if __name__ == '__main__':
    sys.exit(main())
