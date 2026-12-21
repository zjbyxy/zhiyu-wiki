!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "欢迎安装知隅 · LLM Wiki"
  !define MUI_WELCOMEPAGE_TEXT "Windows x64 测试版 · 尚未签名$\r$\n$\r$\n升级前请保存编辑、备份重要资料并退出旧版。沿用原安装目录和安装范围即可保留原配置。$\r$\n$\r$\n安装目录只用于程序文件。请将知识库放在文档等独立目录，避免升级或卸载时丢失资料。$\r$\n$\r$\n首次打开可以直接体验离线示例，无需 API 密钥。"
  !insertmacro MUI_PAGE_WELCOME
  !define MUI_FINISHPAGE_TEXT "安装完成。启动知隅后，可以创建知识库、打开已有库，或先试用示例。$\r$\n$\r$\n使用 AI 问答和整理时，再到「设置 → 模型接入」配置聊天模型。"
!macroend

!macro customUnWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "卸载知隅 · LLM Wiki"
  !define MUI_WELCOMEPAGE_TEXT "请保存编辑并退出知隅。卸载将移除程序目录，保留本机用户配置、已保存的凭据和独立目录中的知识库。$\r$\n$\r$\n若要清除密钥，请先在应用设置中清除。请确认安装目录中没有个人文件。"
  !insertmacro MUI_UNPAGE_WELCOME
!macroend

; Do not terminate the user's editing session, even during a silent upgrade.
!macro customCheckAppRunning
  checkZhiyu:
    nsProcess::_FindProcess /NOUNLOAD "${APP_EXECUTABLE_FILENAME}"
    Pop $R0
    nsProcess::_Unload
    StrCmp $R0 603 zhiyuClosed
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "请先保存工作，退出所有 LLM Wiki 窗口后按「重试」。如果已退出，请稍等片刻再试。" /SD IDCANCEL IDRETRY checkZhiyu
    SetErrorLevel 2
    Quit
  zhiyuClosed:
!macroend
