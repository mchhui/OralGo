# 开口英语

[打开在线书架](https://mchhui.github.io/OralGo/)

适合手机和平板亮屏使用的逐句跟读器。打开 [index.html](index.html) 就能查看书架和课文。应用自带原创示例 [A Morning in the Mountains](format/example.book.json)，共 24 句，分两页。

## 练习

1. 在书架打开一本课本。上下滑动浏览，点选一句，再点一次听示范。左右滑动换页，点击页码可直接跳页。键盘左右键翻页、上下键选句。
2. 点麦克风，填写腾讯云智聆口语评测（新版）凭证并允许录音。等待开口时在设备上监听，检测到人声后开始记录，默认静音约 1.8 秒后提交本句。暂停、切句会丢弃未录完的内容。离开前台会暂停。
3. 获得有效评分才算已读。默认要求综合分至少 75 且完整度至少 90%。绿点表示至少通过一次，橙点表示待加强。点分数查看反馈。通过后自动继续，连续两次未通过会播放示范。右上角可调整跟读设置。
4. 书架的「…」可以导出课本、重置进度或移除课本。导出只含原始课文。切换浏览器、域名或设备不会同步进度。

## 凭证和数据

- 先在腾讯云开通[智聆口语评测新版](https://cloud.tencent.com/document/product/1774/107347)。AppID 使用腾讯云数字账号应用 ID。
- 推荐[临时访问凭证](https://cloud.tencent.com/document/product/1774/107352)。将 TmpSecretId、TmpSecretKey、Token 分别填到 SecretId、SecretKey、Token。过期后需要重新填写。若在自己信任的环境用子账号调试，应仅授权 `soe:SpeakingAssessmentStream`，长期凭证的 Token 留空。请勿使用主账号密钥。
- 只在你信任的页面输入凭证。浏览器端的脚本可以访问正在使用的凭证。凭证只在内存中使用，刷新后需重填。请勿分享网络调试日志或含鉴权参数的连接地址。
- 每次评测会将当前句子和录音直接发送到腾讯云，重读也可能产生费用。示范优先使用本地英语语音，具体由设备语音服务提供。最近 12 条录音只暂存在内存，离开课本后清除。请留意环境噪声可能触发录音。
- 课本、位置、已读标记、最近评分和历史最高分存入 IndexedDB。练习偏好在 localStorage。清除网站数据会清除记录。

## 导入格式

UTF-8 JSON 文件只包含两个字段。每项是一句可以直接开口读的英文，英文句子评测每句上限 30 词。长句可以先拆开，数字和符号建议提前写成英文读法。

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
- 浏览器测试使用 Python Playwright 与 Chromium，可用环境变量 `CHROME_PATH` 指定 Chrome 程序。运行 `python tests/reader.py`。测试使用独立临时浏览器环境和本地测试凭证，模拟评分。
- 修改示例课本时需同步 index.html 底部的内嵌副本，浏览器测试会校验两者一致。
