/**
 * JoinQuant 每日自动签到
 * 流程: cookie恢复/账密登录 -> 打开签到 -> 切片混淆滑块验证码(整图+拼图块相关匹配找缺口)
 *       -> 人形抖动拖拽(中途实时校准传动比) -> 结果校验 -> 重试
 * 用法: node jq_checkin.js   (凭据见同目录 jq_config.json)
 * 输出: jq_last_run.json + 截图; 退出码 0=成功 1=失败
 */
const fs = require('fs');
const path = require('path');
let chromium;
try { ({ chromium } = require('playwright-core')); }
catch (e) { ({ chromium } = require(process.env.PW_CORE || 'C:/Users/Administrator/.workbuddy/binaries/node/workspace/node_modules/playwright-core')); }

const CHROME = process.env.CHROME_PATH || 'C:/Users/Administrator/.agent-browser/browsers/chrome-152.0.7977.42/chrome.exe';
// 配置读取: 优先本地 jq_config.json(不入库), 其次模板; 支持环境变量覆盖
function loadCfg() {
  let cfg = {};
  for (const f of ['jq_config.json', 'jq_config.example.json']) {
    try { cfg = JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8')); break; } catch (e) {}
  }
  if (process.env.JQ_USER) cfg.user = process.env.JQ_USER;
  if (process.env.JQ_PWD) cfg.pwd = process.env.JQ_PWD;
  if (process.env.JQ_HEADLESS != null) cfg.headless = process.env.JQ_HEADLESS === '1';
  if (process.env.JQ_MAX_ATTEMPTS) cfg.maxAttempts = parseInt(process.env.JQ_MAX_ATTEMPTS, 10) || 5;
  return cfg;
}
const CFG = loadCfg();
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const FLOOR_URL = 'https://www.joinquant.com/view/user/floor?type=mainFloor';
const LOGIN_URL = 'https://www.joinquant.com/user/login/index';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => Math.floor(rand(a, b + 1));
const now = () => new Date().toISOString();
const log = (...a) => console.log(now(), ...a);

// ---------- 验证码: 页面内重建连贯图 + 拼图块, 相关匹配找缺口 ----------
// 原理: 每个 slice div 的 base64 是同一张"竖条乱序"的 363x142 图,
//       div 按 background-position 取 11x71 窗口、按布局位置摆放 -> 连贯显示图
async function solveCaptchaGap(page) {
  return await page.evaluate(async () => {
    const cap = document.querySelector('.valid-code__div');
    if (!cap) return { err: 'no captcha div' };
    const capRect = cap.getBoundingClientRect();
    let sliceImg = null, pieceB64 = null;
    const slices = [];
    for (const el of cap.children) {
      const m = (el.getAttribute('style') || '').match(/base64,([A-Za-z0-9+/=]+)/);
      if (!m) continue;
      const r = el.getBoundingClientRect();
      if (Math.round(r.width) === 56) { if (!pieceB64) pieceB64 = m[1]; continue; }
      const bp = getComputedStyle(el).backgroundPosition; // "-286px 0px"
      const parts = bp.split(' ').map(s => parseFloat(s) || 0);
      slices.push({ b64: m[1], sx: -parts[0], sy: -parts[1], dx: Math.round(r.left - capRect.left), dy: Math.round(r.top - capRect.top), dw: Math.round(r.width), dh: Math.round(r.height) });
    }
    if (!sliceImg && slices.length) sliceImg = slices[0].b64;
    if (!sliceImg || !pieceB64) return { err: 'images not found' };
    const loadImg = b64 => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('img load fail')); im.src = 'data:image/png;base64,' + b64; });
    let scrambled, pcImg;
    try { [scrambled, pcImg] = await Promise.all([loadImg(sliceImg), loadImg(pieceB64)]); } catch (e) { return { err: 'decode fail' }; }
    // 重建连贯图
    const W = scrambled.naturalWidth, H = scrambled.naturalHeight;
    const c1 = document.createElement('canvas'); c1.width = W; c1.height = H;
    const x1 = c1.getContext('2d', { willReadFrequently: true });
    for (const s of slices) x1.drawImage(scrambled, s.sx, s.sy, s.dw, s.dh, s.dx, s.dy, s.dw, s.dh);
    const bg = x1.getImageData(0, 0, W, H).data;
    const pw = pcImg.naturalWidth, ph = pcImg.naturalHeight;
    const c2 = document.createElement('canvas'); c2.width = pw; c2.height = ph;
    const x2 = c2.getContext('2d', { willReadFrequently: true }); x2.drawImage(pcImg, 0, 0);
    const pc = x2.getImageData(0, 0, pw, ph).data;
    // 拼图块: 不透明像素内容 + 边界轮廓
    const mask = [], pv = [];
    for (let v = 0; v < ph; v++) for (let u = 0; u < pw; u++) {
      const i = (v * pw + u) * 4;
      if (pc[i + 3] > 128) { mask.push(u, v); pv.push(pc[i], pc[i + 1], pc[i + 2]); }
    }
    const N = mask.length / 2;
    // 背景灰度梯度(边缘能量)
    const gray = new Float32Array(W * H);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = 0.299 * bg[p] + 0.587 * bg[p + 1] + 0.114 * bg[p + 2];
    const gm = new Float32Array(W * H);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      gm[i] = Math.abs(gray[i + 1] - gray[i - 1]) + Math.abs(gray[i + W] - gray[i - W]);
    }
    // 拼图块边界点(透明相邻)
    const border = [];
    const has = (u, v) => (u >= 0 && v >= 0 && u < pw && v < ph) && pc[(v * pw + u) * 4 + 3] > 128;
    for (let k = 0; k < mask.length; k += 2) {
      const u = mask[k], v = mask[k + 1];
      if (!has(u - 1, v) || !has(u + 1, v) || !has(u, v - 1) || !has(u, v + 1)) border.push(u, v);
    }
    const pieceMean = pv.reduce((a, b) => a + b, 0) / pv.length;

    // 皮尔逊扫描(粗+精两轮)
    const pearsonAt = (gx, gy) => {
      let ex = 0, ey = 0, exy = 0, ex2 = 0, ey2 = 0;
      const n = pv.length;
      for (let j = 0, k = 0; j < pv.length; j += 3, k += 2) {
        const i = ((gy + mask[k + 1]) * W + (gx + mask[k])) * 4;
        const a = pv[j], b = bg[i];
        const a1 = pv[j + 1], b1 = bg[i + 1];
        const a2 = pv[j + 2], b2 = bg[i + 2];
        ex += a + a1 + a2; ey += b + b1 + b2;
        exy += a * b + a1 * b1 + a2 * b2;
        ex2 += a * a + a1 * a1 + a2 * a2;
        ey2 += b * b + b1 * b1 + b2 * b2;
      }
      const m = pv.length; // 3N
      const cov = exy / m - (ex / m) * (ey / m);
      const vx = ex2 / m - (ex / m) * (ex / m);
      const vy = ey2 / m - (ey / m) * (ey / m);
      if (vx <= 1e-6 || vy <= 1e-6) return -1;
      return cov / Math.sqrt(vx * vy);
    };
    const edgeAt = (gx, gy) => {
      let s = 0;
      for (let k = 0; k < border.length; k += 2) s += gm[(gy + border[k + 1]) * W + (gx + border[k])];
      return s / (border.length / 2);
    };
    let best = { score: -2, gx: -1, gy: -1 };
    const dbg = window.__JQ_DEBUG__;
    if (N > 400) {
      // 方法A: 内容相关 (背景缺口处是变暗的同内容, 皮尔逊对线性亮度变化不变)
      for (let gy = 0; gy + ph <= H; gy += 2)
        for (let gx = 0; gx + pw <= W; gx += 2) {
          const sc = pearsonAt(gx, gy);
          if (sc > best.score) best = { score: sc, gx, gy };
        }
      for (let gy = Math.max(0, best.gy - 2); gy <= Math.min(H - ph, best.gy + 2); gy++)
        for (let gx = Math.max(0, best.gx - 3); gx <= Math.min(W - pw, best.gx + 3); gx++) {
          const sc = pearsonAt(gx, gy);
          if (sc > best.score) best = { score: sc, gx, gy };
        }
      const ret = { gx: best.gx, gy: best.gy, score: +best.score.toFixed(3), method: 'content-ncc', piecePx: N, W, H };
      if (dbg) ret.coUrl = c1.toDataURL('image/png');
      return ret;
    } else {
      // 方法B: 缺口轮廓边缘能量
      for (let gy = 0; gy + ph <= H; gy++)
        for (let gx = 0; gx + pw <= W; gx++) {
          const sc = edgeAt(gx, gy);
          if (sc > best.score) best = { score: sc, gx, gy };
        }
      return { gx: best.gx, gy: best.gy, score: +best.score.toFixed(1), method: 'border-edge', piecePx: N, W, H };
    }
  });
}

// ---------- 验证码可见性 (注意: wrapper 是 fixed 定位, offsetParent 恒为 null, 不能用它判断) ----------
async function captchaVisible(page) {
  return await page.evaluate(() => {
    const d = document.querySelector('.validCode-dialog');
    const h = document.querySelector('.valid-code__drag-handle');
    if (!d || !h) return false;
    if (getComputedStyle(d).display === 'none' || getComputedStyle(d).visibility === 'hidden') return false;
    return h.getBoundingClientRect().width > 0;
  });
}

// ---------- 人形拖拽 (中途实时校准传动比) ----------
async function dragTo(page, gx) {
  const handle = await page.$('.valid-code__drag-handle');
  const piece = await page.$('.valid-code__hq');
  const cont = await page.$('.valid-code');
  if (!handle || !piece || !cont) throw new Error('drag elements missing');
  const hb = await handle.boundingBox();
  const cb = await cont.boundingBox();
  const sx = hb.x + hb.width / 2, sy = hb.y + hb.height / 2;
  const p0 = (await piece.boundingBox()).x - cb.x;
  await page.mouse.move(sx + rand(-3, 3), sy + rand(-2, 2), { steps: randInt(3, 8) });
  await sleep(rand(150, 400));
  await page.mouse.down();
  await sleep(rand(80, 200));
  // 先拖 ~55px 测传动比
  let cur = 0;
  const calDx = 55;
  for (let x = 0; x < calDx; x += randInt(4, 9)) {
    cur = Math.min(x, calDx);
    await page.mouse.move(sx + cur, sy + Math.sin(x / 6) * 1.2 + rand(-0.7, 0.7), { steps: 1 });
    await sleep(rand(6, 22));
  }
  await page.mouse.move(sx + calDx, sy + rand(-1, 1), { steps: 2 });
  await sleep(rand(40, 120));
  const p1 = (await piece.boundingBox()).x - cb.x;
  const ratio = (p1 - p0) / calDx;
  const needPiece = gx - p0;
  const total = ratio > 0.05 ? calDx + (needPiece - (p1 - p0)) / ratio : gx;
  log(`drag: p0=${p0.toFixed(1)} p1=${p1.toFixed(1)} ratio=${ratio.toFixed(3)} targetHandle=${total.toFixed(1)} (gap gx=${gx})`);
  // 剩余路径: ease-out + 过冲 + 回落
  const remain = total - calDx;
  const over = remain > 30 ? rand(3, 7) : 0;
  const n = randInt(22, 38);
  let lastPause = 0;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const ease = 1 - Math.pow(1 - t, 2.4);
    const x = calDx + remain * ease + over * Math.min(1, t * 2);
    const y = sy + Math.sin(i / 2.7) * 1.4 + rand(-0.9, 0.9);
    await page.mouse.move(sx + x, y, { steps: 1 });
    let d = rand(6, 24);
    if (Math.random() < 0.12) d += rand(30, 90); // 偶发停顿
    await sleep(d);
  }
  // 回落到目标
  await page.mouse.move(sx + total + over * 0.4, sy + rand(-0.6, 0.6), { steps: 2 });
  await sleep(rand(60, 140));
  await page.mouse.move(sx + total, sy + rand(-0.4, 0.4), { steps: 2 });
  await sleep(rand(120, 300));
  await page.mouse.up();
  return total;
}

// ---------- 页面状态 ----------
async function readState(page) {
  return await page.evaluate(() => {
    const dlg = document.querySelector('.validCode-dialog');
    const h = document.querySelector('.valid-code__drag-handle');
    const captcha = !!(dlg && h && getComputedStyle(dlg).display !== 'none' && getComputedStyle(dlg).visibility !== 'hidden' && h.getBoundingClientRect().width > 0);
    const texts = [];
    for (const el of document.querySelectorAll('.el-message, .el-dialog, [class*="toast"]')) {
      if (!el.innerText || !el.innerText.trim()) continue;
      if (el.closest('.validCode-dialog')) continue; // 排除验证码弹窗自身文案
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      texts.push(el.innerText.trim().replace(/\s+/g, ' ').slice(0, 80));
    }
    let signText = '';
    for (const el of document.querySelectorAll('*')) {
      if ([...el.childNodes].some(n => n.nodeType === 3 && n.textContent.includes('签到'))) { signText = el.textContent.trim().replace(/\s+/g, ''); break; }
    }
    const all = texts.join(' | ');
    const fail = /失败|错误|再试|重试|验证不通过/.test(all);
    const okToast = /签到成功/.test(all);
    const already = /今日已签到|已签到/.test(all);
    return { captcha, texts, signText, fail, okToast, already };
  });
}

async function getSignButtonText(page) {
  return await page.evaluate(() => {
    for (const el of document.querySelectorAll('*')) {
      if ([...el.childNodes].some(n => n.nodeType === 3 && n.textContent.includes('签到'))) {
        return el.textContent.trim().replace(/\s+/g, '');
      }
    }
    return '';
  });
}

async function clickSignButton(page) {
  return await page.evaluate(() => {
    for (const el of document.querySelectorAll('*')) {
      if ([...el.childNodes].some(n => n.nodeType === 3 && n.textContent.includes('签到'))) { el.click(); return true; }
    }
    return false;
  });
}

// ---------- 登录 ----------
async function doLogin(page) {
  log('need login, goto', LOGIN_URL);
  await page.goto(LOGIN_URL, { waitUntil: 'load', timeout: 45000 });
  await sleep(1500);
  await page.click('text=密码登录').catch(() => {});
  await sleep(600);
  await page.fill('input[name="username"]', CFG.user);
  await page.fill('input[name="pwd"]', CFG.pwd);
  await page.evaluate(() => { const c = document.querySelector('#agreementBox'); if (c && !c.checked) c.click(); });
  await sleep(300);
  let clicked = false;
  for (const b of await page.$$('button, a.login-btn, .login-btn, input[type=submit]')) {
    const t = (await b.innerText().catch(() => '')).trim();
    if (t.replace(/\s/g, '') === '登录') { await b.click(); clicked = true; break; }
  }
  log('login clicked:', clicked);
  await sleep(3500);
  if (await captchaVisible(page)) {
    log('captcha on login, solving...');
    await solveCaptchaLoop(page, CFG.maxAttempts, 'login');
  }
}

// ---------- 验证码循环 ----------
async function solveCaptchaLoop(page, maxAttempts, tag) {
  for (let a = 1; a <= maxAttempts; a++) {
    if (!(await captchaVisible(page))) {
      const st = await readState(page);
      if (!st.fail) { log(`[${tag}] captcha gone, assume passed (attempt ${a})`); return true; }
      return false;
    }
    const sol = await solveCaptchaGap(page);
    log(`[${tag}] attempt ${a}: ${JSON.stringify(sol)}`);
    if (!sol || sol.gx < 0) { await sleep(1500); continue; }
    try { await dragTo(page, sol.gx); } catch (e) { log('drag error', e.message); }
    await sleep(2200);
    await page.screenshot({ path: path.join(__dirname, `jq_${tag}_a${a}.png`) });
    if (!(await captchaVisible(page))) {
      const st = await readState(page);
      log(`[${tag}] captcha closed after attempt ${a}; texts=${JSON.stringify(st.texts)}`);
      if (!st.fail) return true;
      // 失败提示但弹窗已关 -> 重新触发
      if (tag === 'checkin') { await clickSignButton(page); await sleep(1500); }
      continue;
    }
    await sleep(1200); // 等刷新新图
  }
  return false;
}

// ---------- 主流程 ----------
(async () => {
  const result = { time: now(), status: 'unknown', attempts: 0, login: false, detail: [] };
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: !!CFG.headless, args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900'] });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    await ctx.addInitScript(() => { try { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); } catch (e) {} });
    const cookieFile = path.join(__dirname, 'jq_cookies.json');
    if (fs.existsSync(cookieFile)) { try { await ctx.addCookies(JSON.parse(fs.readFileSync(cookieFile, 'utf8'))); log('cookies restored'); } catch (e) { log('cookie restore fail'); } }
    const page = await ctx.newPage();

    await page.goto(FLOOR_URL, { waitUntil: 'load', timeout: 45000 });
    await sleep(2500);
    if (page.url().includes('login')) { await doLogin(page); await page.goto(FLOOR_URL, { waitUntil: 'load', timeout: 45000 }); await sleep(2500); }
    if (page.url().includes('login')) { result.status = 'login_failed'; throw new Error('still on login page'); }
    result.login = true;
    fs.writeFileSync(cookieFile, JSON.stringify(await ctx.cookies(), null, 1));

    let btn = await getSignButtonText(page);
    log('sign button text:', JSON.stringify(btn));
    if (btn.includes('已签到')) {
      result.status = 'already'; result.detail.push('按钮已是已签到');
    } else {
      await clickSignButton(page);
      await sleep(2000);
      let st = await readState(page);
      if (st.okToast && !st.captcha) {
        result.status = 'success'; result.detail.push('无验证码直接成功: ' + JSON.stringify(st.texts));
      } else if (await captchaVisible(page)) {
        const ok = await solveCaptchaLoop(page, CFG.maxAttempts, 'checkin');
        result.attempts = CFG.maxAttempts;
        await sleep(1500);
        const btn2 = await getSignButtonText(page);
        st = await readState(page);
        log('after loop: button=', JSON.stringify(btn2), 'texts=', JSON.stringify(st.texts));
        if (btn2.includes('已签到') || st.okToast) result.status = 'success';
        else result.status = 'fail';
        result.detail.push('按钮: ' + btn + ' -> ' + btn2, 'texts: ' + JSON.stringify(st.texts));
      } else {
        // 可能点了没反应或已有提示弹窗
        st = await readState(page);
        result.status = (st.okToast || st.already) ? (st.already ? 'already' : 'success') : 'fail';
        result.detail.push('no captcha; texts=' + JSON.stringify(st.texts));
      }
    }
    await page.screenshot({ path: path.join(__dirname, 'jq_result.png') });
  } catch (e) {
    result.error = e.message;
    if (result.status === 'unknown') result.status = 'error';
    log('ERROR:', e.message);
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
  fs.writeFileSync(path.join(__dirname, 'jq_last_run.json'), JSON.stringify(result, null, 1));
  log('RESULT:', result.status, JSON.stringify(result.detail));
  process.exit(result.status === 'success' || result.status === 'already' ? 0 : 1);
})();
