/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** ICP 备案号，部署环境注入，见 .env.example */
  readonly VITE_ICP_NO?: string
  /** 公安联网备案号 */
  readonly VITE_GONGAN_NO?: string
  /** 公安备案号里的数字段，用于精确查询 */
  readonly VITE_GONGAN_CODE?: string
  /** 后端 API 基地址；留空表示同源 */
  readonly VITE_API_BASE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
