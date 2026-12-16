/**
 * JoinQuant 微信【二维码扫码】登录 (刷新 cookie / 登录凭据)
 * ------------------------------------------------------------------
 * 与 jq_wechat_login.js(依赖本机微信PC客户端 + 缓存profile 的快捷登录)不同:
 *   本脚本使用全新浏览器上下文打开聚宽微信登录二维码,
 *   把二维码保存为 jq_qrcode.png, 用户用【手机微信扫一扫】并确认即可登录。
 *   不依赖本机微信PC是否登录、不依赖任何缓存的 Chrome profile —— 换机器也能用。
 *
 * 流程:
 *   1) launch chromium (有头, 便于用户看到二维码窗口)
 *   2) 打开聚宽登录页 -> 点微信图标 -> 进入 open.weixin.qq.com qrconnect 扫码页
 *   3) 抓取 .js_qrcode_img 元素截图 -> jq_qrcode.png (二维码过期自动刷新时重新截图)
 *   4) 轮询等待用户手机扫码+确认 -> 跳回 joinquant 已登录
 *   5) 保存 cookie 到 jq_cookies.json, 写 jq_qr_login_status.json, 退出码 0=成功
 *
 * 用法: node jq_qr_login.js        (可设 WAIT_MS 环境变量调整等待秒数, 默认 300000ms)
 *      扫码后若长时间未跳转, 检查手机微信是否点了"确认登录"。
 */
const fs = require('fs');
const path = require('path');

// playwright-core: 优先本地安装, 否则回退到本机绝对路径
let chromium;
try { ({ chromium } = require('playwright-core')); }
catch (e) { ({ chromium } = require(process.env.PW_CORE || 'C:/Users/Administrator/.workbuddy/binaries/node/workspace/node_modules/playwright-core')); }

const CHROME = process.env.CHROME_PATH || 'C:/Users/Administrator/.agent-browser/browsers/chrome-152.0.7977.42/chrome.exe';
const WORKDIR = __dirname;
const COOKIE_FILE = path.join(WORKDIR, 'jq_cookies.json');
const QR_FILE = path.join(WORKDIR, 'jq_qrcode.png');
const STATUS_FILE = path.join(WORKDIR, 'jq_qr_login_status.json');
const LOGIN_URL = 'https://www.joinquant.com/user/login/index';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const WAIT_MS = parseInt(process.env.WAIT_MS || '300000', 10);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => new Date().toISOString();
const log = (...a) => console.log(now(), ...a);
function setStatus(s, extra) {
  try { fs.writeFileSync(STATUS_FILE, JSON.stringify({ time: now(), status: s, ...(extra || {}) }, null, 1)); } catch (e) {}
}

(async () => {
  let browser, ctx, qrPage;
  try {
    setStatus('starting');
    browser = await chromium.launch({ executablePath: CHROME, headless: false,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900'] });
    ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    const page = await ctx.newPage();

    setStatus('opening_login');
    await page.goto(LOGIN_URL, { waitUntil: 'load', timeout: 45000 });
    await sleep(1500);
    const clicked = await page.evaluate(() => {
      const el = document.querySelector('.js-jq-login-wechat');
      if (el) { el.click(); return true; }
      return false;
    });
    if (!clicked) { setStatus('wechat_icon_not_found'); throw new Error('微信登录图标 .js-jq-login-wechat 未找到'); }
    log('wechat icon clicked');

    // 等 qrconnect 页出现
    setStatus('waiting_qr_page');
    const dl = Date.now() + 20000;
    while (Date.now() < dl) {
      for (const p of ctx.pages()) { if (p.url().includes('open.weixin.qq.com')) { qrPage = p; break; } }
      if (qrPage) break;
      await sleep(400);
    }
    if (!qrPage) { setStatus('qr_page_not_found'); throw new Error('未进入微信二维码页'); }
    log('qr page:', qrPage.url());

    // 等二维码图片并截图存盘; 记录 src, 变化时(过期刷新)重新截图
    setStatus('waiting_qr_image');
    let lastSrc = '';
    let saved = false;
    const imgWait = Date.now() + 15000;
    while (Date.now() < imgWait && !saved) {
      try {
        const img = qrPage.locator('img.js_qrcode_img').first();
        if (await img.count() && await img.isVisible()) {
          await img.screenshot({ path: QR_FILE });
          lastSrc = await img.getAttribute('src') || '';
          saved = true;
          log('QR saved ->', QR_FILE, 'src=', lastSrc.slice(-40));
        }
      } catch (e) {}
      if (!saved) await sleep(400);
    }
    if (!saved) { setStatus('qr_image_not_found'); throw new Error('二维码图片未找到'); }
    setStatus('waiting_scan', { qrFile: QR_FILE });
    log('>>> 请用【手机微信扫一扫】扫描 jq_qrcode.png 或浏览器窗口中的二维码, 并在手机上点"确认登录"');

    // 轮询: 二维码刷新则重存; 检测跳回已登录
    let ok = false, landedUrl = '';
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      // 二维码刷新检测
      try {
        const img = qrPage.locator('img.js_qrcode_img').first();
        if (await img.count()) {
          const src = await img.getAttribute('src') || '';
          if (src && src !== lastSrc) {
            await img.screenshot({ path: QR_FILE });
            lastSrc = src;
            log('QR refreshed ->', QR_FILE, 'src=', src.slice(-40));
          }
        }
      } catch (e) {}

      for (const p of ctx.pages()) {
        try {
          const u = p.url();
          if (u.startsWith('https://www.joinquant.com/') && !u.includes('/user/login') && !u.includes('open.weixin.qq.com')) {
            ok = true; landedUrl = u; qrPage = p; break;
          }
        } catch (e) {}
      }
      if (ok) break;
      await sleep(800);
    }

    if (!ok) {
      let diag = '';
      for (const p of ctx.pages()) { try { diag += p.url() + ' || '; } catch (e) {} }
      setStatus('scan_timeout', { diag });
      throw new Error('等待扫码登录超时(二维码可能已过期/未点确认)。最后页面: ' + diag);
    }

    await sleep(2000);
    const cookies = await ctx.cookies();
    fs.writeFileSync(COOKIE_FILE, JSON.stringify(cookies, null, 1));
    await qrPage.screenshot({ path: path.join(WORKDIR, 'jq_qr_login_ok.png') }).catch(() => {});
    log('LOGIN SUCCESS, cookie saved (' + cookies.length + '), url=', landedUrl);
    setStatus('success', { url: landedUrl, cookies: cookies.length });
    await browser.close().catch(() => {});
    process.exit(0);
  } catch (e) {
    log('ERROR:', e.message);
    setStatus('error', { error: e.message });
    if (browser) await browser.close().catch(() => {});
    process.exit(1);
  }
})();
