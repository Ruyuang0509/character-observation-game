# AI 角色觀察屋（暫名）

玩家設定角色、關係與世界，看角色在 2D 公寓裡自己生活、對話，故事由角色的動機與行動後果推進。角色決策由玩家自備金鑰的 AI 模型提出，遊戲後端驗證後才成立。

目前只有規格，還沒有程式碼。

- 規格：[docs/character-observation-game-spec.md](docs/character-observation-game-spec.md)
- 資料契約：[docs/contracts/](docs/contracts/)
- 驗證契約與範例：`python docs/contracts/validate.py`（需要 Python 3.10 以上與 jsonschema 4.18 以上；結束碼 0 通過、1 失敗、2 未執行）

和 `workspace/oc-house`（小屋觀察）是不同專案，只借用設計做法，見規格第 14 節。
