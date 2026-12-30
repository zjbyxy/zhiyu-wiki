# 模型服务快捷配置

预设核对日期：2026-12-05。点击服务商后同时填写服务地址和模型名称，输入该平台的 API 密钥、确认发送说明，再点击“保存并测试连接”。服务商可能调整模型可用性，账号权限和余额也会影响连接；模型名称仍可手动编辑。

| 服务商   | API 基础地址                                        | 默认模型             | 官方资料                                                                                       |
| -------- | --------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------- |
| DeepSeek | `https://api.deepseek.com`                          | `deepseek-flash`     | [API 文档](https://api-docs.deepseek.com/)                                                     |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus`          | [百炼兼容接口](https://help.aliyun.com/en/model-studio/compatibility-of-openai-with-dashscope) |
| Kimi     | `https://api.moonshot.cn/v1`                        | `kimi-k3.1-pro`      | [开放平台接入](https://platform.kimi.com/docs/get-api-key)                                     |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4`              | `glm-5.4`            | [兼容接口文档](https://docs.bigmodel.cn/cn/guide/develop/openai/introduction)                  |
| MiniMax  | `https://api.minimax.cn/v1`                         | `MiniMax-M3.1-Flash` | [兼容接口文档](https://platform.minimax.cn/docs/api-reference/text-openai-api)                 |

千问使用北京地域密钥；其他预设同样采用国内平台接口。国际站密钥或编程套餐的专用地址不应与这些通用接口混用，可选择“自定义”填写对应地址。

点击预设本身不发请求。切换到不同服务地址时会清空未保存的密钥，并要求重新确认发送说明。保存不同地址且密钥留空时，会移除旧地址对应的密钥；相同地址下留空保留旧密钥。当前仅保存一组活动连接，并非多服务商密钥保险箱。

密钥使用 Windows 系统保护加密，保存在应用用户配置中，知识库内不存密钥。服务端请求使用非流式 Chat Completions；连接测试只发送测试文本。已通过五家地址、模型及请求鉴权的模拟测试，未使用真实付费密钥逐家调用。

## 本地 OCR

扫描页先由 PDF.js 渲染，再交给 [Windows OcrEngine](https://learn.microsoft.com/en-us/uwp/api/windows.media.ocr.ocrengine) 识别。可用语言取决于本机安装的 Windows OCR 语言包；设置内可检测。识别临时图片放在系统临时目录，处理结束删除，不作为图片上传到模型。
