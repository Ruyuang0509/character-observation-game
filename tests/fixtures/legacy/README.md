# Legacy baseline fixtures

這批檔案是 QA 在修改任何 save reader 之前，直接啟動兩個唯讀 legacy checkout，僅透過 localhost HTTP API 錄下的證據。交易帶、逐次提交 digest 與裸存檔均由 `tools/legacy-baseline/collect.mjs` 一次寫出；請勿手改 fixture 內容。

## 寫者與產生方式

- `87c5eda` 的 `apps/server/src/server.ts` 實際匯出 `rs_core.1`。
- `42d04b5` 的 `apps/server/src/server.ts` 實際匯出 `rs_m6.1`。
- 每個寫者使用 seed `5f2c9a7e13b40d68` 與 `a17c0de5b1a5e001`，各搜尋 2,000 ticks。
- model proposal 使用同一 checkout 的 `apps/web/src/mock-provider.ts` normal-mode 邏輯；已逐版原樣移植到 `tools/legacy-baseline/mock-providers.mjs`，只移除 TypeScript 型別與未使用的錯誤模式。未讀取 API key，亦未連外。
- 每局依序實際呼叫 create、claim、advance、decisions、proposal、abandon/fallback、save、export；每個 HTTP exchange 都依發生順序寫入 tape。digest 在每個 create/advance/proposal/fallback 回應當下獨立抄錄，包含無事件的 advance。
- tape 超過目標大小時依 exchange 邊界分段；以 `segment.index` 與 exchange index 串回完整順序。

重新產生（輸出目錄必須先是空的）：

```powershell
node tools/legacy-baseline/collect.mjs
node tools/legacy-baseline/verify-manifest.mjs
```

暫存 SQLite 與 server log 會寫到 `.codex-run/legacy-baseline-*`。

## Save points

| writer | 條件 | 結果 |
|---|---|---|
| `87c5eda` | a：普通切點 | 找到：seed `5f2c9a7e13b40d68`，tick 1080，seq 0。建局及 claim 後、第一次 advance 前的普通切點；沒有進行中的動作或事件。 |
| `87c5eda` | b：非發話動作與待完成意圖 | 找到：seed `5f2c9a7e13b40d68`，tick 1085，seq 1。角色 chr_azhe 正在執行非發話動作 move_to；意圖由 evt_000001 設定，完成事件尚未發生。 |
| `87c5eda` | c：繞開佔位者的已承諾路徑 | 兩個 seed、各 2000 ticks 內未找到；未強制造資料。 |
| `87c5eda` | d：holder 與 owner 不同 | 找到：seed `5f2c9a7e13b40d68`，tick 1300，seq 123。itm_umbrella 的 built-in owner 是 chr_azhe，公開狀態的 holder 已是 chr_xiaoqing。 |
| `42d04b5` | a：普通切點 | 找到：seed `5f2c9a7e13b40d68`，tick 1080，seq 0。建局及 claim 後、第一次 advance 前的普通切點；沒有進行中的動作或事件。 |
| `42d04b5` | b：非發話動作與待完成意圖 | 找到：seed `5f2c9a7e13b40d68`，tick 1302，seq 70。角色 chr_azhe 正在執行非發話動作 move_to；意圖由 evt_000069 設定，完成事件尚未發生。 |
| `42d04b5` | c：繞開佔位者的已承諾路徑 | 找到：seed `5f2c9a7e13b40d68`，tick 1363，seq 246。chr_xiaoqing 的原承諾路徑含 chr_wenwen 當下佔用格 15,5；path_rerouted 後仍在行走。 |
| `42d04b5` | d：holder 與 owner 不同 | 找到：seed `a17c0de5b1a5e001`，tick 1304，seq 73。itm_umbrella 的 built-in owner 是 chr_azhe，公開狀態的 holder 已是 chr_wenwen。 |

## Current rs_m6.3 對照

| legacy writer | seed | 結果 |
|---|---|---|
| `87c5eda` | `5f2c9a7e13b40d68` | 可執行；第一個差異在 state_version 0（exchange 0，digest）。 |
| `42d04b5` | `5f2c9a7e13b40d68` | 可執行；第一個差異在 state_version 181（exchange 205，digest）。 |

重播保留 tape 的動作輸出與轉移順序，只映射由伺服器新產生的 run／decision／save ID，以及依當前 context 重算的 base version 與 digest；在第一個差異後停止，避免把已分歧狀態誤當同一條歷史。

## 檔案

| path | role | size | sha256 |
|---|---:|---:|---|
| `42d04b5-5f2c9a7e13b40d68-digests.json` | digests | 385.4 KiB | `7878f767f95464221e9e08662feaca5494fc21de448f6461fe437c0da334b95b` |
| `42d04b5-5f2c9a7e13b40d68-divergence.json` | divergence | 71.5 KiB | `f9432b47cac0ac37b375b0d1c11f8a47a4327e4607ac2db8075d0cfa21cbf81c` |
| `42d04b5-5f2c9a7e13b40d68-tape-001.json` | tape | 843.2 KiB | `b0976df200ec4d4ca10ea7d28d3f0a7806f57b03e72f499dd21f02c5fee5b9a7` |
| `42d04b5-5f2c9a7e13b40d68-tape-002.json` | tape | 848.3 KiB | `52b4eb46a4a9079ce54d0426a3200e34a4f8db9318cf867b8f489144a4054a88` |
| `42d04b5-5f2c9a7e13b40d68-tape-003.json` | tape | 839.7 KiB | `6554a8d8913f9554fbd85c64929ada32ad00d7e2d9abc503e03212672bb07a63` |
| `42d04b5-5f2c9a7e13b40d68-tape-004.json` | tape | 839.4 KiB | `19a44ce92c75cf126d5d25f57191da808e5b9918f55d5943c183d9a9a45db4a0` |
| `42d04b5-5f2c9a7e13b40d68-tape-005.json` | tape | 848.3 KiB | `847e77bba926ca9d61eed3d4bca1aa592ebd01bd728da497e8edbd8947e74b74` |
| `42d04b5-5f2c9a7e13b40d68-tape-006.json` | tape | 840.5 KiB | `bd2577aa5965b67ec9cf9bd4233371d879bf838bf96ed30a209e8650675c8ea0` |
| `42d04b5-5f2c9a7e13b40d68-tape-007.json` | tape | 847.8 KiB | `fb73b1621ababfb50944586aeed6fafb74d1bd2ab5df8fdea97236b01d8e982d` |
| `42d04b5-5f2c9a7e13b40d68-tape-008.json` | tape | 848.2 KiB | `2fbcd9111a67f7db4f6cf5fed2bc60d514c1b09d4cede5576f4fdb09b1d932af` |
| `42d04b5-5f2c9a7e13b40d68-tape-009.json` | tape | 845.2 KiB | `e9eab6c8d8862378b780c40e8d3858a1f5960957aa88d246dfbc50efdc5f9462` |
| `42d04b5-5f2c9a7e13b40d68-tape-010.json` | tape | 838.6 KiB | `dd6523e06fdc8a437bfd1826d76c39be4f204fb6adfb721c1a874d6f2bc85830` |
| `42d04b5-5f2c9a7e13b40d68-tape-011.json` | tape | 847.5 KiB | `50d27c36545102d7a1ecd246c1f5dd527c34e309fbdc1d203ba40afb9e563c6a` |
| `42d04b5-5f2c9a7e13b40d68-tape-012.json` | tape | 843.5 KiB | `aa88a74f2fa7cf15f969876f615fbb14ac7e17488a86ff1c2c8379b8a0a6165e` |
| `42d04b5-5f2c9a7e13b40d68-tape-013.json` | tape | 844.2 KiB | `b25e9f848cd90b6e316fee1188a6cdd64fcbe2570f9b7ae8ebbcbf7308291259` |
| `42d04b5-5f2c9a7e13b40d68-tape-014.json` | tape | 771.1 KiB | `8d56c386d0bcc67c03378a6827c33b6377980b60e1dc74e315242a4abce6905d` |
| `42d04b5-a17c0de5b1a5e001-digests.json` | digests | 430.9 KiB | `18a5bd1a91e3f2d8a1774b7d0aec4cd793347534c888dd6dabe68e875d76a978` |
| `42d04b5-a17c0de5b1a5e001-tape-001.json` | tape | 846.5 KiB | `a983a193934acac0e5c7451fd5e37a4a864e51b5a854df19f4002379f124eabd` |
| `42d04b5-a17c0de5b1a5e001-tape-002.json` | tape | 846.3 KiB | `241000f3e47c71d371bb7c1eac814cbb31dfa4d626cbdacf2ffd022714476f55` |
| `42d04b5-a17c0de5b1a5e001-tape-003.json` | tape | 839.5 KiB | `83751459da4c84aedb87295d364a87862331f1754daf525af402d0e9a896f92d` |
| `42d04b5-a17c0de5b1a5e001-tape-004.json` | tape | 843.3 KiB | `ef8d393f722517407363f336f276520d191604e6f47baf36f0332d46bae12c20` |
| `42d04b5-a17c0de5b1a5e001-tape-005.json` | tape | 840.7 KiB | `b01c2747086cca034e54e97d03b0329d4907fc0af84f59088226c1fb253a95be` |
| `42d04b5-a17c0de5b1a5e001-tape-006.json` | tape | 845.3 KiB | `35ff92609ea01e0b054c567cc3ea955f9368cf8fcab520f4734e9b7b16a58cb6` |
| `42d04b5-a17c0de5b1a5e001-tape-007.json` | tape | 843.5 KiB | `1f490c75b00847473db60c081f31e0ed38eaa6bd9337db2983c890fca8fa7f15` |
| `42d04b5-a17c0de5b1a5e001-tape-008.json` | tape | 846.9 KiB | `60487b4a8b390f801bd84ee52b2d100886a02deef6079f2533d7c004cfe0f717` |
| `42d04b5-a17c0de5b1a5e001-tape-009.json` | tape | 838.2 KiB | `48f1f24ce0284203693a116893212b93a029101be5c77d5085e38d098c42208d` |
| `42d04b5-a17c0de5b1a5e001-tape-010.json` | tape | 847.1 KiB | `df0c490819ac194549498488fa884aecc11d68fafdc73336085db4b4f693d596` |
| `42d04b5-a17c0de5b1a5e001-tape-011.json` | tape | 845.7 KiB | `15f9c9951a56c00989f0bb78a0a5f9ac22ec08e009180413a8ed4f6ce58296a8` |
| `42d04b5-a17c0de5b1a5e001-tape-012.json` | tape | 845.6 KiB | `9a69c7a26d7d9e2227b3a929ae54ceaff9052f3b0fc293b0177b9751645de8cd` |
| `42d04b5-a17c0de5b1a5e001-tape-013.json` | tape | 847.8 KiB | `ee4fd4d682e97aca1f9a41e05488c8dd41dc9543db5007043f09d37b80391b52` |
| `42d04b5-a17c0de5b1a5e001-tape-014.json` | tape | 845.5 KiB | `d4f085dc989bd10fde267ff98269c1dc8d903384a71bd8526afeccd53d238e57` |
| `42d04b5-a17c0de5b1a5e001-tape-015.json` | tape | 845.3 KiB | `dcf604064247af0d7b47a56e1c00bc486521f6346393d764cb74348ae60ec5c2` |
| `42d04b5-a17c0de5b1a5e001-tape-016.json` | tape | 840.8 KiB | `952c5e4c86483018d4e3edc3df1f7be3dbe6a380526dd53545ce2604c6d8661f` |
| `42d04b5-a17c0de5b1a5e001-tape-017.json` | tape | 847.8 KiB | `8191fd0e0ee380469d4651d9aa2389fee0429266f47910bce10d128a6bd3b295` |
| `42d04b5-a17c0de5b1a5e001-tape-018.json` | tape | 72.4 KiB | `17d841d1491e2a24be0b3873380ec411468dd822cae4151886c385787a6e42bf` |
| `42d04b5-snapshot-a.json` | snapshot-a | 14.9 KiB | `281e69a5a870cd684c99dd7fa93ce31842a439e5c960f8183261f0656e4f0683` |
| `42d04b5-snapshot-b.json` | snapshot-b | 64.3 KiB | `39417b4ad9e381550b15473c465525bfe6915dc12c024146cda6d53595c8a63c` |
| `42d04b5-snapshot-c.json` | snapshot-c | 193.3 KiB | `e053c5bc015faf99262d76e89d6c28b7f9355788459e6f4437740adc921b1661` |
| `42d04b5-snapshot-d.json` | snapshot-d | 66.8 KiB | `b5b2bc68ba8aca7b734e79bd87e57ae01f3a072023e3bf1b0332e6d371ee80e0` |
| `87c5eda-5f2c9a7e13b40d68-digests.json` | digests | 177.8 KiB | `d9ecbbb06d784d8ce8caf8f2621defce3529efce0720970d69a4643291b77c31` |
| `87c5eda-5f2c9a7e13b40d68-divergence.json` | divergence | 1.1 KiB | `46db1ccc6f038083e9a453d2a2eb7bf1363801f72f168f4fd5e6cc851d098643` |
| `87c5eda-5f2c9a7e13b40d68-tape-001.json` | tape | 839.4 KiB | `9d38eb8fd6ee4aae8da23d81c9ab15af0f2c72fe8ac63f19943f678a443521ef` |
| `87c5eda-5f2c9a7e13b40d68-tape-002.json` | tape | 845.7 KiB | `05a742ec2d988634887cc287921bac74efccc006a4fa6e5461cc93d71901b520` |
| `87c5eda-5f2c9a7e13b40d68-tape-003.json` | tape | 842.6 KiB | `68a8bf32301032fc504ffeddb150e00aef64f82a0aa95d531d882e9000d18600` |
| `87c5eda-5f2c9a7e13b40d68-tape-004.json` | tape | 848.3 KiB | `71e45c338b3b3e9e81547dbf7365447819fea43466f27fe68aa891ed16a37d68` |
| `87c5eda-5f2c9a7e13b40d68-tape-005.json` | tape | 843.7 KiB | `4c97036b645b8aec297bc651775f554073f6958b0dfc2436894cfcdea711bfca` |
| `87c5eda-5f2c9a7e13b40d68-tape-006.json` | tape | 846.1 KiB | `7a79e5b65bc1a4f9bcd9d17dfa85fea3183d77a77bbee87ec709de176eaf58a1` |
| `87c5eda-5f2c9a7e13b40d68-tape-007.json` | tape | 847.4 KiB | `7f2beaf6602bca70d8d234d84a7856d6e9c01256a5c242f0711fe2aa092b6f34` |
| `87c5eda-5f2c9a7e13b40d68-tape-008.json` | tape | 141.0 KiB | `39d844990d56f7a618f6ec566f9dce2cdc6b4293ec4ea7f7d519aa87fe9f0963` |
| `87c5eda-a17c0de5b1a5e001-digests.json` | digests | 177.6 KiB | `21c29a8e88bbe90b7d10205bdc8d448186ccc75999686c396ca24c0c8490e42d` |
| `87c5eda-a17c0de5b1a5e001-tape-001.json` | tape | 847.8 KiB | `e44ded76e8e22fe16219d887c565d051b4de41b5bd5cdd733bc2e9710da8d7d8` |
| `87c5eda-a17c0de5b1a5e001-tape-002.json` | tape | 845.2 KiB | `d718edd8f98d251cd5dd9ecd7e8defacb2aa91afb59c85a9aeb8b3f769b87136` |
| `87c5eda-a17c0de5b1a5e001-tape-003.json` | tape | 842.8 KiB | `a508dd83dc29d35c79f756337a01be4421b8772d2cefa37302335596b503dbb5` |
| `87c5eda-a17c0de5b1a5e001-tape-004.json` | tape | 843.8 KiB | `82dbe80acb1a838ed4504b089f70ff1f7a49e59e3106a341003b5eac6c698832` |
| `87c5eda-a17c0de5b1a5e001-tape-005.json` | tape | 847.1 KiB | `41e02dd79de812ce1ab6dde13984a4d54cb1a29bb632f32240b1f57c959090f5` |
| `87c5eda-a17c0de5b1a5e001-tape-006.json` | tape | 846.4 KiB | `a342058918af9d4ea5ec0cfda0e0f73282f9a9b20518bae7764cd50983e61eea` |
| `87c5eda-a17c0de5b1a5e001-tape-007.json` | tape | 473.3 KiB | `a40b60087cc8be659971552b0144165e970d1a0eb408b42db8b4cdb1e4a583ef` |
| `87c5eda-snapshot-a.json` | snapshot-a | 9.8 KiB | `ba0ea0b4e5b5cb21d031af8e3a68c834f7439e6465dd9bcdfdc6e3766f13e8b5` |
| `87c5eda-snapshot-b.json` | snapshot-b | 10.5 KiB | `219e69fc575bee2ac4cb3412189bf4441fe2940be69a66e37d0e4ff16132032a` |
| `87c5eda-snapshot-d.json` | snapshot-d | 93.0 KiB | `4a8017ca34cba3676ca1f483b0e3323ebd52fc66e556bf2cee857eb30e4a80a7` |

`manifest.json` 的 sha256 是上表 evidence files 的權威索引；README 與 manifest 本身不自我雜湊。
