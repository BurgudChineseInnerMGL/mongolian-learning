/**
 * `hls.js/light` 没有自带类型声明：包里的 .d.ts 只挂在主入口 `hls.js` 上。
 *
 * light 版是同一份代码裁掉字幕 / 备用音轨 / EME 之后的构建（体积约为完整版的 60%），
 * 娱乐面板只放直播、用不到这些，所以走 light，再用这里把类型指回主入口
 * —— 两边的 API 是同一套，差别只在运行时功能。
 */
declare module 'hls.js/light' {
  import Hls from 'hls.js'
  export * from 'hls.js'
  export default Hls
}
