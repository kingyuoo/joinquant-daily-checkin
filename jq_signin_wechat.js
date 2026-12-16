/**
 * 聚宽签到总编排 (微信登录版): 替代直接跑 jq_checkin.js
 * 流程:
 *   1) 跑 jq_checkin.js (用现有 cookie 签到)
 *   2) 若结果 success/already -> 结束(退出0)
 *   3) 否则(cookie过期/login_failed) -> 刷新登录凭据(jq_cookies.json):
 *        - 默认 JQ_LOGIN_MODE=qr     : 跑 jq_qr_login.js  -> 显示微信二维码, 手机微信扫码+确认刷新 cookie
 *                                      (不依赖本机微信PC客户端/缓存profile, 换机器也能用)
 *        - 可选 JQ_LOGIN_MODE=quick  : 跑 jq_wechat_login.js -> 本机微信PC快捷登录(全自动, 需本机已登录微信)
 *   4) 登录成功 -> 再跑一次 jq_checkin.js 完成签到
 * 结果: 写 jq_last_run.json (沿用签到脚本结果); stdout 打印每步; 退出码 0=签到成功/已签到
 * 用法: node jq_signin_wechat.js
 *       JQ_LOGIN_MODE=qr      (默认) 二维码扫码登录
 *       JQ_LOGIN_MODE=quick          本机快捷登录(旧版全自动)
 *       WAIT_MS=300000               二维码扫码等待毫秒数(默认 5 分钟)
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const NODE = process.execPath; // 用当前 node 运行子进程, 避免硬编码版本路径
const WORKDIR = __dirname;
const CHECKIN = path.join(WORKDIR, 'jq_checkin.js');
const LOGIN_MODE = (process.env.JQ_LOGIN_MODE || 'qr').toLowerCase();
const WXLOGIN = path.join(WORKDIR, LOGIN_MODE === 'quick' ? 'jq_wechat_login.js' : 'jq_qr_login.js');
const RESULT = path.join(WORKDIR, 'jq_last_run.json');
const LOG = path.join(WORKDIR, 'jq_orchestrate.log');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => new Date().toISOString();
const log = (...a) => {
  const line = now() + ' ' + a.join(' ');
  console.log(line);
  try { fs.appendFileSync(LOG, line + '\n'); } catch (e) {}
};

function run(script, label) {
  log(`=== RUN ${label} ===`);
  const r = spawnSync(NODE, [script], { cwd: WORKDIR, encoding: 'utf8', timeout: 180000, windowsHide: false });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  log(`=== END ${label} exit=${r.status} ===`);
  return { status: r.status, error: r.error && r.error.message };
}

function readStatus() {
  try { return JSON.parse(fs.readFileSync(RESULT, 'utf8')).status; } catch (e) { return 'unknown'; }
}

(async () => {
  // 轮1: 直接签到
  let r = run(CHECKIN, 'checkin#1');
  let st = readStatus();
  log('checkin#1 status =', st);
  if (st === 'success' || st === 'already') { log('DONE: already signed / success'); process.exit(0); }

  // 轮2: 刷新登录凭据 (二维码扫码 / 本机快捷登录)
  log('need re-login (status=' + st + ', mode=' + LOGIN_MODE + ')');
  const wl = run(WXLOGIN, LOGIN_MODE === 'quick' ? 'wechat-quick-login' : 'qr-login');
  if (wl.status !== 0) {
    log('wechat login FAILED; keeping original result');
    process.exit(1);
  }

  // 等一会儿让 cookie 落盘
  await sleep(2000);

  // 轮3: 再签到
  r = run(CHECKIN, 'checkin#2');
  st = readStatus();
  log('checkin#2 status =', st);
  process.exit(st === 'success' || st === 'already' ? 0 : 1);
})();
