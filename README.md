# 开口英语

[打开在线书架](https://mchhui.github.io/OralGo/)

适合手机和平板亮屏使用的逐句跟读器。打开 [index.html](index.html) 就能查看书架和课文。应用自带原创示例 [A Morning in the Mountains](format/example.book.json)，共 24 句，分两页。

## 练习

1. 在书架打开一本课本。上下滑动浏览，轻点选句，长按英文单词查音标，点底部「示范」听当前句。左右滑动换页，点击页码可直接跳页。键盘左右键翻页、上下键选句。
2. 点麦克风，填写腾讯云智聆口语评测（新版）凭证并允许录音。等待开口时在设备上监听，检测到人声后开始记录，默认静音约 1.8 秒后提交本句。暂停、切句会丢弃未录完的内容。离开前台会暂停。
3. 获得有效评分才算已读。默认要求综合分至少 75 且完整度至少 90%。绿点表示至少通过一次，橙点表示待加强。点分数查看反馈。通过后自动继续，连续两次未通过会播放示范。右上角可调整跟读设置。
4. 书架的「…」可以导出课本、重置进度或移除课本。导出只含原始课文。切换浏览器、域名或设备不会同步进度。

## 长按查音标

按住课文中的单词约半秒，松开后音标仍会显示。查词不会切句或计入已读。点空白处或按 Esc 关闭。遇到多种读音时会一并列出，需结合语境选择。

- 首次查词时，在「设置 → DeepSeek 音标」中填写自己的 [DeepSeek API Key](https://platform.deepseek.com/api_keys) 并应用。也可从查词弹窗打开设置。查音标和腾讯云评测可独立使用。
- 每次长按先查本浏览器的 IndexedDB。命中时可离线查看，也无需密钥。没有缓存时会将选中的单词和固定的音标生成指令直接发给 DeepSeek，按[账号用量计费](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。课文上下文、录音和腾讯云凭证不会发给 DeepSeek。
- 采用 [DeepSeek 的 JSON 输出](https://api-docs.deepseek.com/zh-cn/guides/json_mode/)，只缓存通过格式检查的美式 IPA。不同词形（如 read 和 reads）分开缓存。模型可能给出错误的发音或重音，结果仅用于学习参考，不参与腾讯云评分。在设置中可单独清空音标缓存，之后重新查询会再次计费。

## 凭证和数据

- 先在腾讯云开通[智聆口语评测新版](https://cloud.tencent.com/document/product/1774/107347)。AppID 使用腾讯云数字账号应用 ID。
- 推荐[临时访问凭证](https://cloud.tencent.com/document/product/1774/107352)。将 TmpSecretId、TmpSecretKey、Token 分别填到 SecretId、SecretKey、Token。过期后需要重新填写。若在自己信任的环境用子账号调试，应仅授权 `soe:SpeakingAssessmentStream`，长期凭证的 Token 留空。请勿使用主账号密钥。
- 腾讯云凭证与 DeepSeek 密钥各有独立的本机保存选项，默认只在当前页面使用。勾选并应用后，同一浏览器下次打开会自动恢复。取消勾选并应用会删除保存的副本，当前页仍可继续使用。点「清除」可同时移除本页和本机副本。临时凭证仍会过期。
- 本机保存使用 Web Crypto 加密，密文和不可导出的解密密钥一起存入单独的 IndexedDB。自动恢复意味着同源网页脚本也可能读取或使用这些凭证，包括同一 GitHub Pages 域名下的其他项目。只在可信的个人设备和站点上启用，避免分享网络调试日志或含鉴权参数的连接地址。
- 每次评测会将当前句子和录音直接发送到腾讯云，重读也可能产生费用。示范优先使用本地英语语音，具体由设备语音服务提供。最近 12 条录音只暂存在内存，离开课本后清除。请留意环境噪声可能触发录音。
- 课本、位置、已读标记、最近评分和历史最高分存入 IndexedDB。练习偏好在 localStorage。清除网站数据会清除记录。

## 导入格式

UTF-8 JSON 文件只包含两个字段。`lines` 每项是一条英文练习，数字和符号建议提前写成英文读法。无需在课本里配置模式。

按空白分隔单词，逐条自动切换[腾讯云评测模式](https://cloud.tencent.com/document/product/1774/107373)。1–30 词用句子模式，31–120 词用段落模式。两种模式均显示整体评分和逐词反馈。超过 120 词的条目可以导入和浏览，录音前会提示拆分。

段落模式[每 20 词计一次调用](https://cloud.tencent.com/document/product/1774/107342)，不足 20 词按一次计。两种模式均在本地录完后一次上传，受[录音识别接口](https://cloud.tencent.com/document/product/1774/107497)的 60 秒限制，应用在 58 秒时自动提交。读不完的长段落建议按意群拆分。

```json
{
  "bookname": "A Quiet Room",
  "lines": [
    "I set a bowl of apples on the table.",
    "A stripe of sunlight falls across the wall."
  ]
}
```

[格式校验文件](format/book-v1.schema.json) · [示例课本](format/example.book.json)

## 运行与发布

无需构建。电脑端可直接打开 index.html。完整录音和离线缓存建议使用 HTTPS 或 localhost。在项目目录运行 `python -m http.server 5182 --bind 127.0.0.1`，再访问 [本地书架](http://127.0.0.1:5182/)。

手机使用时，将根目录的 HTML、CSS、JS、app.webmanifest 和 assets 目录原样放在 HTTPS 静态站点，同样支持部署在 GitHub Pages 项目子目录。只上传应用程序，不要上传任何凭证、私人课本或录音。浏览器首次加载并缓存完成后可以离线打开书架，腾讯云评分需要联网。

## 开发测试

- Node.js 22 下运行 `node --test tests/*.test.cjs`，使用模拟音频和模拟网络。
- 浏览器测试使用 Python Playwright 与 Chromium，可用环境变量 `CHROME_PATH` 指定 Chrome 程序。运行 `python tests/reader.py`、`python tests/lookup.py` 和 `python tests/credentials.py`。测试使用临时浏览器环境与虚构凭证，模拟评分与在线查词。
- 修改示例课本时需同步 index.html 底部的内嵌副本，浏览器测试会校验两者一致。
