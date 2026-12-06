# engineering-automations
A portfolio of engineering automation tools

# Failed Product Information Retrieval
A local web app for searching engineering failure records, opening their source documents, and reading a short digest in which every statement links back to its source. A small PowerShell server handles sign-in, limits each role to the record groups it may see, and keeps search history. It uses only synthetic data and does not call an external AI service.

# Dependency Radar
A browser app that shows which downstream tasks a delayed task will affect, and explains each alert with the dependency chain behind it. It has Jira-style board, timeline, and list views, flags schedule data problems that can hide an impact, and notifies the owner of each affected task in the app. Owners confirm the impact and approve any schedule change; the app only recommends.

# PDF Compare
A browser tool that compares 2 to 8 revisions of a PDF and shows what changed. It has three modes: text and embedded images, wiring diagrams, and engineering drawings, which it aligns automatically when the page size, scale, or rotation differs. It can build a merged PDF report with matching pages side by side, and the files never leave the browser.