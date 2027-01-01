/**
 * 首帧主题预置（在 CSS / 打包产物之前同步执行）。
 *
 * 为什么单独成文件而不是内联 <script>：发布构建的 CSP 是 `script-src 'self'`，
 * 内联脚本会被拦掉。这个文件同步加载，跑到这里时 body 还没解析完，
 * data-theme 已经落到 <html> 上，深色主题用户不会先看到一帧白底。
 *
 * 主题来源：localStorage 里的缓存（store 切换主题时会写），
 * 没缓存时跟随系统；store 读到真实设置后会再校正一次。
 */
;(function () {
  var KEY = 'aelux.theme'
  var pref = 'system'
  try {
    pref = localStorage.getItem(KEY) || 'system'
  } catch (e) {
    /* 隐私模式 / 存储被清空：按跟随系统处理 */
  }
  var dark =
    pref === 'dark' ||
    (pref !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
  var root = document.documentElement
  root.setAttribute('data-theme', dark ? 'dark' : 'light')
  root.setAttribute('data-boot', 'on')
  /* 遮幕登场时刻：撤幕时按它算「启动动画起码播够一轮」，快启也不会一闪而过 */
  window.__aeluxBootAt = (window.performance && performance.now) ? performance.now() : Date.now()
})()
