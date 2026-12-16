/**
 * JoinQuant 微信快捷登录 (全自动)
 *
 * 前置: 本机微信 PC 客户端已登录态(账号 Mingyu), 停在"进入微信"确认框或已在主界面;
 *       本机 Chrome 用户数据目录含微信 web 登录态(checklogin 成功 => fastLogin=true)。
 *
 * 流程:
 *   0) Python native: 自动点掉"进入微信"确认框(若存在), 确保微信已登录
 *   1) 同步真实 Chrome profile (Cookies/Local Storage) 到独立目录(新版Chrome禁止默认目录调试)
 *   2) launchPersistentContext -> 打开聚宽个人主页 -> 若已登录直接保存cookie返回
 *   3) 打开登录页 -> 点 .js-jq-login-wechat -> 微信 qrconnect 页
 *   4) 等 .js_quick_login_btn (fastLogin=true) -> 同时启动 Python watch 自动点微信"允许"授权框
 *   5) 点快捷登录按钮 -> 等待跳回 joinquant 已登录 -> 保存 cookie 到 jq_cookies.json
 * 退出码 0=登录成功, 1=失败
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
let chromium;
try { ({ chromium } = require('playwright-core')); }
catch (e) { ({ chromium } = require(process.env.PW_CORE || 'C:/Users/Administrator/.workbuddy/binaries/node/workspace/node_modules/playwright-core')); }
const CHROME = process.env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PYTHON = process.env.PYTHON_PATH || 'C:/Users/Administrator/AppData/Local/Programs/Python/Python312/python.exe';
const REAL_USERDATA = process.env.CHROME_USERDATA || 'C:/Users/Administrator/AppData/Local/Google/Chrome/User Data';
const WORKDIR = __dirname;
const PROFILE = path.join(WORKDIR, 'jq_chrome_profile');
const NATIVE = path.join(WORKDIR, 'jq_wechat_native.py');
const COOKIE_FILE = path.join(WORKDIR, 'jq_cookies.json');
const STATUS_FILE = path.join(WORKDIR, 'jq_wechat_login_status.json');
const LOGIN_URL = 'https://www.joinquant.com/user/login/index';
const FLOOR_URL = 'https://www.joinquant.com/view/user/floor?type=mainFloor';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => new Date().toISOString();
const log = (...a) => console.log(now(), ...a);
function setStatus(s, extra) { try { fs.writeFileSync(STATUS_FILE, JSON.stringify({ time: now(), status: s, ...(extra || {}) }, null, 1)); } catch (e) {} }

function runPy(args) {
  return new Promise(resolve => {
    const p = spawn(PYTHON, [NATIVE, ...args], { cwd: WORKDIR });
    let out = '';
    p.stdout.on('data', d => { out += d.toString(); process.stdout.write('[native] ' + d.toString()); });
    p.stderr.on('data', d => process.stdout.write('[native-err] ' + d.toString()));
    p.on('close', code => resolve({ code, out }));
  });
}

function syncProfile() {
  try {
    fs.mkdirSync(path.join(PROFILE, 'Default'), { recursive: true });
    const cp = (s, d) => { try { fs.copyFileSync(s, d); } catch (e) {} };
    cp(path.join(REAL_USERDATA, 'Local State'), path.join(PROFILE, 'Local State'));
    const sdef = path.join(REAL_USERDATA, 'Default'), ddef = path.join(PROFILE, 'Default');
    for (const rel of ['Network/Cookies', 'Preferences', 'Secure Preferences']) {
      fs.mkdirSync(path.dirname(path.join(ddef, rel)), { recursive: true });
      cp(path.join(sdef, rel), path.join(ddef, rel));
    }
    for (const sub of ['Local Storage', 'Session Storage']) {
      try { fs.cpSync(path.join(sdef, sub), path.join(ddef, sub), { recursive: true, force: true }); } catch (e) {}
    }
    log('profile synced');
  } catch (e) { log('syncProfile warn:', e.message); }
}

(async () => {
  let ctx, watcher = null;
  try {
    setStatus('starting');

    // 0) 确保微信 PC 已进入主界面(点掉"进入微信"确认框, 若存在)
    setStatus('ensuring_wechat_login');
    log('ensure wechat logged in (native once)...');
    await runPy(['once']);
    // 关键: 必须确认微信主界面真正就绪后再同步 profile, 否则 qrconnect 无 web 登录态
    const ready = await runPy(['ready']);
    if (ready.code !== 0) { setStatus('wechat_not_ready'); throw new Error('微信 PC 主界面未就绪(停在进入微信确认框或未登录)'); }
    log('wechat main UI confirmed ready');
    await sleep(1500);

    // 1) 同步 profile
    syncProfile();

    // 2) 启动浏览器
    setStatus('launching_browser');
    ctx = await chromium.launchPersistentContext(PROFILE, {
      executablePath: CHROME, headless: false,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900'],
      viewport: { width: 1280, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
      ignoreHTTPSErrors: true,
    });
    let page = ctx.pages()[0] || await ctx.newPage();

    // 先看是否已登录
    log('check existing login via floor...');
    await page.goto(FLOOR_URL, { waitUntil: 'load', timeout: 45000 }).catch(() => {});
    await sleep(2500);
    if (!page.url().includes('login')) {
      fs.writeFileSync(COOKIE_FILE, JSON.stringify(await ctx.cookies(), null, 1));
      log('already logged in via profile cookie');
      setStatus('already_logged_in');
      await ctx.close(); process.exit(0);
    }

    // 3) 打开登录页, 点微信图标
    log('goto login page...');
    await page.goto(LOGIN_URL, { waitUntil: 'load', timeout: 45000 });
    await sleep(1200);
    const clicked = await page.evaluate(() => { const el = document.querySelector('.js-jq-login-wechat'); if (el) { el.click(); return true; } return false; });
    log('wechat icon clicked:', clicked);
    if (!clicked) { setStatus('wechat_icon_not_found'); throw new Error('wechat icon not found'); }

    // 4) 等快捷登录按钮
    setStatus('waiting_quick_login');
    let quick = null;
    const dl = Date.now() + 25000;
    while (Date.now() < dl) {
      for (const p of ctx.pages()) {
        try { const b = await p.$('.js_quick_login_btn'); if (b && await b.isVisible()) { quick = { page: p, btn: b }; break; } } catch (e) {}
      }
      if (quick) break;
      await sleep(500);
    }
    if (!quick) {
      let diag = '';
      for (const p of ctx.pages()) { try { diag += p.url() + ' :: ' + (await p.evaluate(() => document.body ? document.body.innerText.replace(/\s+/g, ' ').slice(0, 200) : '')) + ' || '; } catch (e) {} }
      log('no quick login btn. diag:', diag);
      setStatus('no_quick_login', { diag });
      await page.screenshot({ path: path.join(WORKDIR, 'jq_wechat_no_quick.png') }).catch(() => {});
      throw new Error('微信快捷登录按钮未出现(需微信PC已登录且profile有web登录态)');
    }
    log('quick login btn found');

    // 启动 native watch: 点击后微信会弹"允许"授权框, 自动点掉
    log('starting native watcher for auth dialog...');
    watcher = spawn(PYTHON, [NATIVE, 'watch', '45'], { cwd: WORKDIR, stdio: 'ignore' });

    await quick.btn.click();
    setStatus('quick_login_clicked');
    log('quick login clicked, waiting redirect...');

    // 5) 等跳回已登录
    let ok = false;
    const dl2 = Date.now() + 45000;
    while (Date.now() < dl2) {
      for (const p of ctx.pages()) {
        try {
          const u = p.url();
          // 必须真正落在聚宽站点且非登录页; 排除 open.weixin.qq.com (其 redirect_uri 参数含编码的 joinquant.com)
          if (u.startsWith('https://www.joinquant.com/') && !u.includes('/user/login') && !u.includes('open.weixin.qq.com')) { ok = true; page = p; break; }
        } catch (e) {}
      }
      if (ok) break;
      await sleep(700);
    }
    if (watcher) { try { watcher.kill(); } catch (e) {} }

    if (!ok) {
      let diag = '';
      for (const p of ctx.pages()) { try { diag += p.url() + ' || '; } catch (e) {} }
      log('login not confirmed. diag:', diag);
      setStatus('login_not_confirmed', { diag });
      throw new Error('点击快捷登录后未跳回已登录页(可能授权框未确认)');
    }

    await sleep(2000);
    fs.writeFileSync(COOKIE_FILE, JSON.stringify(await ctx.cookies(), null, 1));
    await page.screenshot({ path: path.join(WORKDIR, 'jq_wechat_login_ok.png') }).catch(() => {});
    log('LOGIN SUCCESS, cookie saved, url=', page.url());
    setStatus('success');
    await ctx.close();
    process.exit(0);
  } catch (e) {
    log('ERROR:', e.message);
    setStatus('error', { error: e.message });
    if (watcher) { try { watcher.kill(); } catch (e2) {} }
    if (ctx) await ctx.close().catch(() => {});
    process.exit(1);
  }
})();
