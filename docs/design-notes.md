# 設計注意

plan.md §3.7 の 設計注意(参照実装の実測知見) を、
参照実装の実コード (file:line) で裏取りして展開したもの。
plan.md §6 Step 2 の方針に従い、**各項目を「書くべき回帰テストの名前」として提示する**。

`✅` = 参照実装または当時の監査で確認済み / `⬜` = その時点で未実装。
現行ツリーの完了判定は [testing.md](./testing.md) と [responsibility.md](./responsibility.md) のゲートを参照する。

> plan.md §3.7 は「設計注意(参照実装の実測知見)」の項目を回帰テスト化せよと指示している。
> **その指示に従う前に、以下の DN-1 と DN-2 を読むこと。**
> plan.md の記述のうち 1 つは値が誤っており、もう 1 つは前提が古い。
> そのままテスト化すると、誤りが「検証済みの仕様」として固定される。

---

<a id="dn-1"></a>
## DN-1 ✅ ⚠ 地形定数 — **plan.md の値は両方とも誤り**

> plan.md §3.7:
> - 地形定数: `SEA_LEVEL=48`、`LAKE_LEVEL=62`

### 実物

`packages/core/domain/constants.ts`:

```
:16  // Phase 2.1 MC 1.18-aligned. Ocean biome water fills up to this height.
:17  export const SEA_LEVEL = 63
:19  // Phase 2.1 MC 1.18-aligned. Inland lake water surface matches sea level.
:20  export const LAKE_LEVEL = SEA_LEVEL
```

| 定数 | plan.md §3.7 | 実物 | 差 |
| --- | ---: | ---: | --- |
| `SEA_LEVEL` | 48 | **63** | 15 ブロック低い |
| `LAKE_LEVEL` | 62 | **63** | 1 ブロック低い。**かつ独立した定数ではない** |

63 はバニラ Minecraft の海面高度でもある。コメントの "MC 1.18-aligned" と整合する。

### なぜこの誤りが特に危険か

3 つ理由がある。

**1. 誤りが「検証済み仕様」に昇格する。**
この項目は plan.md §3.7 の「回帰テスト化せよ」と指示されたセクションにある。
素直な実装者は `expect(SEA_LEVEL).toBe(48)` を書く。
それが green になった時点で、誤りは検証済みの事実になる。

**2. 存在しない概念（湖面と海面の段差）が生まれる。**
`SEA_LEVEL=48` / `LAKE_LEVEL=62` を採ると、湖面が海面より **14 ブロック高い**。
参照実装に一度も存在しなかった世界になる。
そして「湖と海で水位が違う」を扱う分岐コードが書かれる。
誰も要求していない分岐が、誤った定数を根拠に永続化する。

正しい理解は「**湖面と海面は同一である。両者を区別する定数は存在しない**」。
`LAKE_LEVEL` は `SEA_LEVEL` の別名にすぎない。

**3. 地形の見た目が全く変わる。**
海面が 15 ブロック低いと、同じ高さ場に対して陸地の割合が激増し、
海がほぼ消える。バイオーム分布も変わる。
シードから地形を再現するプロジェクトで、これは根本的な差である。

### mc-worldgen での対応

`domain/constants.ts` に**正しい値と、なぜ plan.md が間違っているかの説明**を書いた。
`LAKE_LEVEL` はリテラル `63` ではなく `SEA_LEVEL` と書いてある。
片方だけ書き換えて乖離することを防ぐためである。

### 書くべき回帰テスト

| テスト名 | 主張 |
| --- | --- |
| ✅ `SEA_LEVEL is 63 — NOT the 48 that plan.md §3.7 states` | `toBe(63)` と `not.toBe(48)` の両方 |
| ✅ `LAKE_LEVEL equals SEA_LEVEL — it is NOT a distinct constant, and NOT 62` | `toBe(SEA_LEVEL)` と `not.toBe(62)` |
| ✅ `DEFAULT_TERRAIN_LEVELS carries both, so generation can be reconfigured without editing code` | 注入可能であること |
| ✅ `never places water above LAKE_LEVEL, anywhere, in any chunk` | 参照実装の `terrain-water-level-invariant.test.ts:28` の移植 |
| ✅ `honours a caller-supplied sea level rather than the baked constant` | 定数が焼き込まれていない |
| ✅ `does put water somewhere, so the sweep above is not vacuously true` | 上の掃引が空虚でない |

実装は `test/terrain-levels.test.ts`。
`not.toBe(48)` / `not.toBe(62)` を明示的に書いてあるのは、
**plan.md を読んだ誰かが「修正」しに来たときに落ちるため**である。

---

<a id="dn-2"></a>
## DN-2 ✅ ⚠ カーバーの水域床ガード — **参照実装では既に修正済み**

> plan.md §3.7:
> - カーバーが川/湖の底をくり抜くと「浮いた水面 + 真っ暗な空洞」になる
>   **(参照実装の重大バグ)**。水域の床マージン検査を最初から入れる

### バグの説明は正確。ただし「重大バグ」という現在形は古い

参照実装は**これを修正済みであり、回帰テストまで付いている**。
つまりこれは「発明を避けるべきバグ」ではなく、**移植すべき修正**である。
しかも修正には非自明な後半があり、それが最も価値の高い部分である。

### 洞窟カーバーの修正

`packages/world/domain/terrain/cave-carver.ts:70-74`:

```typescript
// Keep a solid shell under water bodies: carving the bed away leaves a
// floating water sheet over an unlit cavity (the black-void bug).
if (waterFloorY >= 0 && y >= waterFloorY - CAVE_WATER_FLOOR_MARGIN && y < waterFloorY) {
  continue
}
```

支えているのは柱ごとの最低水位マップ `computeWaterFloorYs`（`cave-carver.ts:18-32`）。
これは意図的に走査範囲を広げている（`:20`）:

```typescript
const scanTop = CAVE_CEILING + CAVE_WATER_FLOOR_MARGIN
```

洞窟の天井のすぐ上にある水床も保護されるようにするためである。

定数は `packages/world/domain/terrain/constants.ts:50`:

```typescript
export const CAVE_WATER_FLOOR_MARGIN = 3
```

`:47-49` のコメントに「洞窟が川/湖の**底**を下から食っていた」と記録されている。

`:67` には「既存の WATER / BEDROCK / AIR は彫らない」という素朴なチェックもあるが、
**それだけが元のバグ版だった**。問題は水そのものではなく、その**床**である。

### 渓谷カーバーの修正 — こちらが本質的に重要

`packages/world/domain/terrain/ravine-carver.ts:41-46`:

```typescript
// Water bodies keep their beds — vanilla surface ravines don't slice rivers open.
if (state.biome === 'OCEAN' || state.biome === 'RIVER') continue
// Same rule for ANY submerged column (lakes, flooded basins): the biome check
// alone let ravines carve lake beds from under their water, leaving a floating
// water sheet over a dark shaft ("hollow lake" black-void bug).
if (blocks[chunkBlockIndexUnchecked(lx, state.surfaceY + 1, lz)] === waterBlockIndex) continue
```

**コメントが修正の歴史をそのまま記録している。**

- 42 行目（biome だけで判定）が**最初の試みで、不十分だった**
- 46 行目（ブロックを直接見る）が**本当の修正**

`PLAINS` の窪地にできた湖は、水没しているが `OCEAN` でも `RIVER` でもない。
biome テストは見逃す。

**両方を移植すること。** biome テストだけを実装すると、
`PLAINS` の湖でバグが再現する。

### 回帰テスト（参照実装側）

- `packages/world/test/cave-carver.test.ts:201` —
  `it('keeps a solid floor shell under water bodies (hollow-lake regression)')`、
  バグの説明が `:202-204` にある
- `packages/world/test/ravine-carver.test.ts:75` —
  `it('keeps lake beds intact: a submerged column on the band is never carved')`、
  経緯が `:76-77`
- `packages/world/test/terrain-water-level-invariant.test.ts:28` —
  `it.effect('never generates water above LAKE_LEVEL')`

### mc-worldgen での対応

`domain/carver.ts` のガードは**ブロックバッファを直接見る**
（`computeWaterFloorYs` は biome マップを一切参照しない）。
つまり `ravine-carver.ts:46` の側から作ってある。

`CarveOptions.waterFloorMargin` を公開してあり、`0` にするとガードが無効になる。
**これはテスト専用の仕掛けである。** バグを再現できない回帰テストは、
今日のコードが今日のコードと等しいことしか主張しない。

### 書くべき回帰テスト

| テスト名 | 主張 |
| --- | --- |
| ✅ `leaves a solid shell of WATER_FLOOR_MARGIN blocks beneath every water body` | ガードが効いている |
| ✅ `the guard is load-bearing: with the margin at 0 the bed really does get eaten` | **バグを実際に再現してみせる** |
| ✅ `protects a submerged column whatever its biome, because it probes blocks not biomes` | biome だけでは不十分だったことを固定 |
| ✅ `finds submerged columns to test against, so the rest is not vacuous` | fixture が空虚でない |
| ✅ `computeWaterFloorYs reports the LOWEST water block, not the surface` | 床であって水面ではない |
| ✅ `computeWaterFloorYs reports -1 for a column with no water` | 水が無い柱 |
| ✅ `R-3: a submerged PLAINS column keeps its bed — and loses it under the biome-only guard` | 渓谷カーバーの 2 層ガード。`waterGuard: 'biome'` が**参照実装の最初の試みを再現して赤くなる** |
| ✅ `R-4: an OCEAN column is refused by the biome layer alone` | biome 層を単独で固定。冗長として消されたら赤くなる |

実装は `test/carver.test.ts`。fixture は**探索して見つける**方式にしてある
（「洞窟が水域の下を通っているチャンク」を探す）。
地形シェイパーを調整したときにテストが壊れるのではなく、fixture が移動する。

### パスの順序も一緒に移植すること

水を入れてから彫る。ガードは水ブロックを探して働くので、
先に彫るとガードが黙って無効になる。

参照実装の順序:
洞窟は装飾の**前**（`generator.ts:102`）、
渓谷は木・草の**後**（`generator.ts:155`、理由は `:141-142`:
渓谷の壁が鉱石と表層を「きれいに切る」ようにするため）。

---

<a id="dn-3"></a>
## DN-3 ✅ THREE.js を import しない（実測確認済み）

> plan.md §3.7 移植元:
> 参照実装は THREE.js import ゼロを実測確認済み — この分離を維持する

**この記述は正しい。** 裏取り済み:

```console
$ grep -rnE "from ['\"](three|three/)" packages/world --include='*.ts' \
    --exclude-dir=node_modules --exclude-dir=dist
$ echo $?
1     # マッチ無し
```

大文字小文字を無視した `grep -i three` は 17 件ヒットするが、
全て英文の "three"（コメント・テスト名）である。例:
`packages/world/domain/end/end-portal-frame.ts:6`「12 filled frames (three per side)」。

1 件は分離が意図的であることの直接の証拠になっている:

```
packages/world/domain/voxel-raycast.ts:3
// Voxel ray traversal (Amanatides & Woo). Replaces three.js Raycaster for block
```

`packages/world/package.json` の依存も
`@ts-minecraft/{core,block,entity,inventory,worker}` + `effect@^3.20.0` のみで、`three` は無い。

### なぜ重要か

この分離があるから世界生成は Worker でも Node でも canvas 無しのテストでも走る。
参照実装のワーカープールパリティテストが成立しているのもこれのおかげである。

### mc-worldgen での対応

**規律ではなく機構にした。**
`tsconfig.base.json` の `lib` に `"DOM"` を入れていないので、
`new THREE.Vector3()` はこのリポジトリのどこにも書けない（型検査で落ちる）。

`package.json` の runtime dependencies は `mc-kernel` / `mc-noise` / `mc-save` / `effect` に限定し、
`mc-render` / `mc-meshing` / `mc-sim` / `three` を直接取り込まないことを回帰テストで固定する。

### 書くべき回帰テスト

| テスト名 | 主張 |
| --- | --- |
| ✅ `ChunkStore.neighbours` exposes the four structural neighbours | `test/chunk-store.test.ts` でジオメトリ依存なしの境界を検証 |
| ✅ `runtime dependencies exclude renderer and simulation packages` | `test/dependency-policy.test.ts` で manifest の直接依存を検証 |
| ✅ `no source file imports 'three'` | `test/dependency-policy.test.ts` が `src` を再帰走査 |
| ✅ `resolved dependency lockfile excludes renderer and simulation packages` | `test/dependency-policy.test.ts` で `pnpm-lock.yaml` の解決済みパッケージ名を検証 |
| ✅ `dependency graph has no transitive path to mc-sim` | `test/dependency-policy.test.ts` が `pnpm list --prod --depth Infinity --json` の全依存ノードを再帰走査し、renderer・simulation 禁止名を検証 |

依存境界の実装は `test/chunk-store.test.ts` と `test/dependency-policy.test.ts` にある。

---

<a id="dn-4"></a>
## DN-4 ✅ 木は格子ジッター配置

> plan.md §3.7:
> - 木は格子ジッター配置（トリビアルな乱数散布は視覚的に偏る）

**正しい。ただし参照実装は結果をもっと具体的に書いている。**

`packages/world/domain/terrain/tree-placer.ts:184-188`
（同じ注記が `tree-placer.config.ts:30-34` にもある）:

> `treeDensity` は**柱ごとの実効確率**（バニラの森で約 0.04）だが、
> 配置は柱ごとのベルヌーイ試行ではなく格子ジッターである —
> 「Independent per-column rolls at forest-like rates fused the radius-2 crowns
> into a walkable leaf slab」

つまり「視覚的に偏る」どころではなく、
**森の密度では半径 2 の樹冠が融合して、プレイヤーが歩ける葉の板になる**。
森と床の違いである。

### ⚠ 格子ジッターは最小間隔を保証しない — 参照実装の配置は不十分である

**ここが DN-4 で最も重要な訂正である。** 参照実装の配置をそのまま移植すると、
参照実装自身が警告している「歩ける葉の板」に**再び到達する**。

参照実装の配置（`tree-placer.ts:169-179`）はセル全体にジッターを振る:

```typescript
wx = cellX * TREE_GRID_SIZE + Math.floor(fract(cellRng * TREE_CELL_JITTER_X_SCALE) * TREE_GRID_SIZE)
```

これが抑えるのは**密度**であって最小間隔ではない。
隣接セルの候補は、片方がセルの上端・もう片方が次のセルの下端に落ちれば **1 ブロック**まで
近づく。実測（`TREE_GRID_SIZE = 4`、384×384 の密走査 815 本）:
最近傍間隔 min 1 / p50 3、樹冠が隣と重なる木 75.6%。
ブロックバッファでは 1 チャンク・1 Y の LEAVES 連結成分が **78 ブロック**
（樹冠 1 個は 21）。docs/testing.md §4-b F-2。

### mc-worldgen の配置 — ジッターを窓に閉じ込める

```typescript
const cellRng = Math.sin(cellX * TREE_RNG_X_SCALE + cellZ * TREE_RNG_Z_SCALE) * TREE_RNG_AMPLITUDE
const jitter = (scale) => TREE_CELL_JITTER_ORIGIN + Math.floor(fract(cellRng * scale) * TREE_CELL_JITTER_SPAN)
wx = cellX * TREE_GRID_SIZE + jitter(TREE_CELL_JITTER_X_SCALE)
wz = cellZ * TREE_GRID_SIZE + jitter(TREE_CELL_JITTER_Z_SCALE)
```

セルの縁に候補が入れない溝が残るので、

```
TREE_MIN_SPACING = TREE_GRID_SIZE - TREE_CELL_JITTER_SPAN + 1 = 8 - 3 + 1 = 6
                >= 2 * TREE_CROWN_RADIUS + 2 = 6
```

が**候補格子の上で構成的に**成立する。`>= 2r + 2` であって `2r + 1` ではないのは、
ちょうど `2r + 1` だと両樹冠の端の柱が隣り合って 4-連結してしまうからである。

この下界は**密度ロールより前**に成り立つ。以降のゲートは候補を減らすだけなので、
バイオームにも水没にも依存せずに検査できる。

密度ロール（`tree-placer.ts:215`）— **セルごとに 1 回**:

```typescript
if (fract(candidate.cellRng * TREE_DENSITY_ROLL_RNG_SCALE) >= treeDensity * TREE_GRID_AREA) { ... }
```

定数: `TREE_GRID_SIZE = 8`、`TREE_GRID_AREA = 64`、`TREE_CELL_JITTER_SPAN = 3`、
`TREE_CROWN_RADIUS = 2`（以上は本リポジトリの決定）、
ジッター `3.97` / `5.23`、密度ロール `2.61`、sin-hash `127.1 / 311.7 / 43758.5453`
（以上は `tree-placer.config.ts:26-41` からの移植）。

`density × TREE_GRID_AREA` の変換により、単位**面積**あたりの期待本数が保たれる。
だから格子が 4×4 から 8×8 になっても本数は変わらない。

### 樹冠の形

`domain/terrain.ts` の `CROWN_LAYERS` は小さいオークの形で、幹の最上段を基準に 4 段ある。

| 段 | 形 | 葉の数 |
| --- | --- | ---: |
| 1 つ上 | 十字（幹の真上を含む） | 5 |
| 幹の最上段 | 3×3 | 8 |
| 1 つ下 | 5×5 から四隅を除いた形 | 20 |
| 2 つ下 | 5×5 から四隅を除いた形 | 20 |

以前は幹の最上段と同じ高さに 1 段だけ葉を置いていたので、上から原木の年輪が見えた。
葉は地表の 2 つ上より低い所には置かない。幹が 2〜3 段の木では下の段をその高さに重ねるので、
葉は 25 枚か 33 枚になる。幹が 4 段以上なら 53 枚である。
半径は 2 のままなので、最小間隔の式は変わらない。

### 最小間隔 6 は密度の上限でもある

間隔 6 を守る配置は最大でも 1/36 ≒ **0.0278 本/柱**しか置けない。
`BIOME_TREE_DENSITY` の FOREST 0.04 / TAIGA 0.03 は**この上限を超えていた** —
融合しない樹冠では原理的に実現できない密度を要求していたのであり、
葉の板はそれを正直に実現した結果である。0.012 / 0.009 に下げた。
上限内だった SAVANNA 0.008 / PLAINS 0.006 / SNOW 0.004 は据え置きである。

### 書くべき回帰テスト

| テスト名 | 主張 |
| --- | --- |
| ✅ `places at most one candidate per grid cell` | セルあたり 1 本が上限 |
| ✅ `keeps candidates TREE_MIN_SPACING apart, which is what stops crowns merging` | 最小間隔。**下界が tight であること**も主張する |
| ✅ `the candidate always lands inside its own cell, in the jitter window` | ジッターが**窓**を越えない（負のセルでも） |
| ✅ `is deterministic: the same cell always yields the same candidate` | 決定論 |
| ✅ `scales density by the cell area, so the per-column figure keeps its meaning` | 変換式。全バイオームで `< 1` |
| ✅ `asks for no more trees than a non-fusing canopy can hold` | 密度の幾何学的上限 1/36 |
| ✅ `grows denser in forest than in plains, at the same coordinates` | 密度が効いている |
| ✅ `never joins two crowns: the largest leaf patch at one Y is exactly one crown` | **生成ブロックでの測定**（`test/tree-canopy.test.ts`） |
| ✅ `covers every trunk: no top log is open to the sky` | 幹の真上が必ず葉である（`test/tree-canopy.test.ts`） |
| ✅ `is tight: one block closer and the two crowns become one patch` | 閾値 6 が load-bearing であること |

実装は `test/biome-and-trees.test.ts`（配置）と `test/tree-canopy.test.ts`（ブロック）。

**旧版の教訓**: この表にはかつて
`keeps candidates at least one cell apart, which is what stops crowns merging` という
✅ が並んでいた。その実装は `gap >= 1` を主張していた —
相異なる 2 柱なら常に真であり、**何も主張していない**。
偽のヘッダコメントと空虚なテストが揃うと、偽の主張が検証済みに見える。

### 木の配置はシードに依存しない（参照実装の性質）

`tree-placer.ts:173` の sin-hash はセル座標のみの関数であり、
**シードを含まない**。これは Overworld の coordinate-only site rule に限られ、Nether fortress の位置決めは `domain/nether-fortress.ts` の seed channel に依存する。

つまり全シードで木の位置が同じである。
シードで木を変えたいなら、それは**移植ではなく挙動の変更**である。
やるなら意図的にやること。

---

<a id="dn-5"></a>
## DN-5 ✅ 水没した柱には木を植えない

plan.md には無いが、参照実装が 7 行のコメントで記録しているバグである
（`tree-placer.ts:200-206`、ガードは `:207`）。

海面より低い表面は湖底・海底であり、そこに植えた幹は水中を突き抜けて生える。

### 書くべき回帰テスト

| テスト名 | 主張 |
| --- | --- |
| ✅ `never plants on a submerged column, whatever the biome says` | biome が FOREST でも水没なら植えない |

---

<a id="dn-6"></a>
## DN-6 ✅ 決定論 — シード未指定のフォールバックを作らない

`(seed, coords) → Chunk` は全域関数でなければならない。
セーブファイルは地形ではなくシードを保存するので、
生成がぶれると**既存の全ワールドが遡って壊れる**。しかも症状はエラーではなく継ぎ目や穴である。

### 参照実装の罠

`packages/world/domain/perlin.ts:42`:

```typescript
const perm = buildPerm(rand ?? Math.random)
```

**シード未指定時にグローバル乱数へフォールバックする。**
呼び出し側 1 箇所が引数を忘れれば、ロードのたびに違う地形が出る。
型エラーもクラッシュも起きない。

生成経路は偶然これを踏んでおらず、
それを保つための専用テストが存在していた
（`packages/world/test/terrain-determinism.test.ts:10-12`）。
だが「引数 1 個の書き忘れ」で発火する地雷が残り続けていた。

### mc-worldgen での対応

**シードを必須にした。** 消すべきフォールバックは存在せず、生成経路は
`@nerima-games/mc-noise` の明示的なシード付き API を直接利用する。

### チャンネルの非相関化

参照実装はチャンネルごとに Weyl 定数を XOR してシードを分離していた
（`noise-primitives.ts:235-245`）:

```typescript
const raw2D = createPerlinNoise2D(mulberry32(seed))
const raw3D = createPerlinNoise3D(mulberry32((seed ^ WEYL_3D) >>> 0))
const continentalness = signedFbm2D(createPerlinNoise2D(mulberry32((seed ^ WEYL_C) >>> 0)), 4, 0.5, 2.0, 1.4)
...
```

チャンネルを非相関化しないと地形の特徴が揃ってしまう。
温度と湿度が同じ生成器を共有すると、暑い地域は必ず湿っていて、
バイオーム表の半分が到達不能になる。

mc-worldgen は文字列キーで導出する（`channelSeed`）。
チャンネル追加のたびにマジックナンバーを発明して文書化する必要がない。

### 書くべき回帰テスト

| テスト名 | 主張 |
| --- | --- |
| ✅ `produces byte-identical blocks for the same seed and coordinate` | 決定論 |
| ✅ `does not depend on the order chunks are generated in` | 順序非依存 |
| ✅ `gives different seeds different worlds` | シードが効いている |
| ✅ `gives different coordinates different terrain under one seed` | 座標が効いている |
| ✅ `handles negative coordinates, where floor-vs-truncate bugs live` | 負座標。`-1/16` は truncate だと 0 |
| ✅ `agrees about the surface height of a column shared by two chunks` | 継ぎ目が出ない |
| ✅ `surfaceHeightAt agrees with what generateChunk actually built` | 安いクエリと本体が乖離しない |
| ✅ `worker output is byte-identical to main-thread output` | `test/terrain-worker-pool-port.test.ts`。Port adapter 経由でも同じ seed × coord の `Chunk` を返す |
| ✅ `a fixed seed × coord matrix hashes to the committed golden value` | `test/chunk-golden.test.ts` と `test/golden/chunk-goldens.json` に固定。参照実装には**存在しない** |

実装は `test/determinism.test.ts`。

---

## DN-7 ✅ ライトグリッドはここが所有し、適用は mc-render

> plan.md §3.7:
> - ライトグリッド（BFS 光伝播、4bit パック）はチャンクデータの一部としてここが所有。
>   適用（描画）は mc-render

実装の公開 façade は `src/domain/light.ts`、ストレージは `src/domain/light-grid.ts`、
全体伝播は `src/domain/light-propagation.ts`、増分更新は `src/domain/light-update.ts`、
キャッシュと無効化は `src/domain/chunk-store-state.ts`、
公開クエリは `ChunkStoreApi.getLight`。構造とファイルの由来は
[public-api.md](./public-api.md) §8 に整理してある。

`application/chunk-store.ts` のヘッダはブロック書き込みパスをこのリポジトリに置く
根拠の 2 番目として「a block write invalidates light」を挙げていた。それが
主張のままだった期間は終わり、`test/light.test.ts` の
`A BLOCK WRITE INVALIDATES LIGHT` が実際に固定している。

実装時に忘れやすい点（すべて実装に反映済み）:

- **移植元のパック処理は `packages/block/domain/light.ts` にある**（`packages/world` ではない）。
  現行実装では `src/domain/light-grid.ts` に分割している。
- BFS は **remove-then-add の 2 キュー**方式。1 キューでは正しくならない
- `FULL_RECOMPUTE_THRESHOLD = 256` を超えたら全再計算に切り替える
- 参照実装は光を**永続化していない**。ロード時に再計算する
  （`chunk-manager-ops-storage.ts:61`）

### 実装状況と残る差分

| 項目 | 状態 | 理由 |
| --- | --- | --- |
| インクリメンタル伝播（固定点キュー） | ✅ | 完全なライトキャッシュへのブロック変更は `updateChunkLights` が増減を同じキューで再評価する。入力キャッシュが不完全な場合は常駐チャンク全体を再計算する |
| チャンク境界をまたぐ伝播 | ✅ | `computeChunkLights` と `updateChunkLights` が常駐する水平隣接チャンクへ伝播する。不在チャンクは閉じた境界として扱う |
| 葉・水の数値減衰 | ⬜ | `package.json` が pin する `@nerima-games/mc-kernel` は `opacityOfBlockId`（`opaque` / `fluid` / `transparentSolid`）、`lightEmissionOfBlockId`、`transmitsLight` を公開するが、葉・水を何レベル減衰させるかの数値は公開していない。ここで数値を発明すると kernel のテーブルを二重所有するため、数値 API が提供されるまで現行の 1 段減衰を維持する |
| ライトキャッシュの永続化 | ✅（非永続） | `ChunkPersistence` と `CHUNK_FORMAT` はブロックとバイオームだけを保存し、ライトキャッシュは保存しない。ロード後のライト要求で常駐チャンク集合を再計算する |

| テスト名 | 主張 |
| --- | --- |
| ✅ `a light level survives a nibble pack/unpack round trip for every level 0..15` | 4bit パック |
| ✅ `packPosLevel round-trips every coordinate in a chunk` | int32 パック |
| ✅ `removing a light source restores the levels that existed before it` | 増減を同じ固定点キューで扱い、全再計算と一致する |
| ✅ `propagates block light across a resident chunk boundary` | 常駐チャンク間のブロック光伝播 |
| ✅ `incremental edits match a full recompute across three resident chunks` | 境界を含む増分更新が全再計算と一致する |

---

## DN-8: Terrain pipeline order

The reference pipeline order is non-obvious, and its comments explain why.

| Pass | Order | Reason |
| --- | --- | --- |
| Water fill | During terrain generation | The carver's guard checks the generated blocks (DN-2). |
| Caves | Before decoration (`generator.ts:102`) | |
| Trees and plants | Decoration pass | |
| Ravines | After decoration (`generator.ts:155`) | The reference cuts through ores and surface cover. This pass stays outside the `decorate` flag, which controls vegetation rather than terrain. |
| Lighting | Last (`terrain-generation-utils.ts:49-52`) | All blocks are final. |

| Test | Claim |
| --- | --- |
| `carving runs after water has been filled, so the water-floor guard has something to find` | `test/carver.test.ts` compares guarded and unguarded generated chunks. |
| `R-6: decoration cannot change what the ravine carves` | `test/ravine.test.ts` compares the ravine result with decoration enabled and disabled. The guard treats water, ice, seagrass, and kelp as water occupants. |
| `R-8: floating trunks over ravines are rare, and stay rare` | Trees can remain suspended because the carver does not track canopy ownership. The current rate is measured and pinned; removing them requires a separate placement or ownership mechanism. |

---

<a id="dn-9"></a>
## DN-9 Seed-fixed goldens detect drift, not correctness

This implements the validation requirement in `plan.md` §3.7 and completion criterion 3 in `docs/testing.md` §3. The committed `test/golden/chunk-goldens.json` stores SHA-256 digests for fixed seed and coordinate samples. `test/chunk-golden.test.ts` compares them with explicit assertions.

### Why these are not snapshots

mc-noise freezes its public contract with `toMatchInlineSnapshot` (`test/public-api.test.ts:60`). Those values are readable scalars; these digests are not. `docs/testing.md` §3 also requires an explicit golden update. The only update path is `pnpm goldens:update`, which prints the changed summaries. A silent rewrite would remove the review signal that makes a golden useful.

### A golden can agree with a bug

mc-noise's `buildPermutation` name was pinned by the API lock and its output by goldens, yet neither check detected a non-bijective table. The goldens recorded whatever that implementation produced (`mc-noise/test/permutation.test.ts:5-26`). Each digest therefore needs an independent check that does not read the committed JSON.

| Digest | Independent checks |
| --- | --- |
| `blocksSha256` | I-1 generated block IDs are declared; I-2 every column has only the floor bedrock; I-3 water reaches its resolved level (DN-1); I-4 water-floor shells remain solid after the full pipeline (DN-2). |
| `biomesSha256` | I-6 stored biome IDs agree with a separate per-column resolver; I-7 every ID belongs to the supported kernel roster. |
| Both | I-8 regenerating a chunk produces identical bytes. |

Other generator properties have their own checks: `test/carver.test.ts` finds a chunk where disabling the cave guard recreates the hollow-bed defect; `test/ravine.test.ts` reproduces the ravine water-guard failure modes; and `test/tree-canopy.test.ts` measures generated canopy connectivity and trunk/plant collisions. Ore and ground-cover behavior are covered in `test/ore.test.ts` and `test/vegetation.test.ts`.

### The coordinate matrix is a spatial sample

The retained fixed coordinates came from an earlier coarse-biome matrix. They still pin generated blocks and concrete kernel biome IDs, but they do not claim one golden per biome. `test/biome-distribution.test.ts` and `test/terrain-distribution.test.ts` survey category distribution separately. The biome digest check also resolves each stored ID independently, so a default-filled biome array cannot pass merely because it is stable.

The matrix includes a decorated and undecorated version of one coordinate, a water-bearing sample, and a ravine sample. The separate survey checks generated categories over a broader fixed multi-seed grid; it does not claim that every registered kernel biome is reachable.

---

<a id="dn-10"></a>
## DN-10 ✅ バイオーム分布の統計テスト — 走査窓は**一番遅い場に対して**測る

docs/testing.md §3 の完了条件 7、§4-b F-5。
`test/biome-distribution.test.ts`。雛形は `test/terrain-distribution.test.ts`。

### F-1 と F-5 は同じ形の欠陥である

F-1: `CONTINENTALNESS_CONTRAST` を 800 ブロック窓で正当化 → 世界の 2 割が平ら。
F-5: バイオーム分布を 384 ブロック窓で測定 → 「DESERT と SNOW は到達不能」という誤結論。
**同じ誤りが 2 回起きており、2 回目は 1 回目と同じ形だと気づかれずに報告された。**

### 180 を流用してはならない

`test/terrain-distribution.test.ts` は「連続性の特徴 40 個以上」を主張する。1/180 だからである。
バイオーム選択が読む場は 3 つあり、周波数が違う:

| 場 | 波長 | どこ |
| --- | ---: | --- |
| temperature | 320 | `climateAt` |
| humidity | 280 | `climateAt` |
| continentalness | 180 | `surfaceHeightAt` → `biomeFor` の OCEAN/BEACH 上書き |

**拘束するのは一番長い 320** である。320 の裾が入る窓は他の 2 つには自動的に十分だからである。
180 基準の「40 特徴」は span 7200 を許すが、7200 は temperature では **22.5 特徴**しかない。
定数を別の母集団の測定から流用する——それが F-1 の誤りそのものである。

### 25 という数字の根拠（実測）

同じ 5 シードで span を振ると、狭くなって劣化するのは希少バイオームの**存在**ではなく
**割合の安定性**である。最も希少な DESERT のシード間ばらつき:

| span | temperature 特徴数 | DESERT（5 シード） | ばらつき |
| ---: | ---: | --- | ---: |
| 4096 | 12.8 | 0.017% .. 0.336% | 20x |
| 5760 | 18.0 | 0.045% .. 0.239% | 5x |
| 7200 | 22.5 | 0.099% .. 0.351% | 3.5x |
| **8192** | **25.6** | **0.086% .. 0.295%** | **3.4x** ← 採用 |
| 16384 | 51.2 | 0.191% .. 0.252% | 1.3x |

**どの span でも 8 バイオーム全部が全シードで出る。** F-5 が報告した「消失」は
もっと狭い窓（384）でないと起きない。

だから 25 は丸い数字ではなく、**下のバンドが実際に妥当である幅**として選んである:
span 4096 では DESERT の最小値 0.017% が本ファイルの DESERT バンドを**下回って落ちる**。
窓を狭めることは精度が落ちることではなく、
**コミット済みの閾値がもう記述していない対象を測ること**である。

### バンドであって割合ではない

実測（5 シード、SURVEY 幾何）:

| バイオーム | 実測 | バンド |
| --- | --- | --- |
| OCEAN | 33.4 .. 35.1% | 0.20 .. 0.50 |
| BEACH | 15.0 .. 16.3% | 0.07 .. 0.28 |
| DESERT | 0.1 .. 0.3% | 0.0002 .. 0.03 |
| SAVANNA | 3.0 .. 4.6% | 0.01 .. 0.12 |
| PLAINS | 20.3 .. 22.5% | 0.10 .. 0.35 |
| FOREST | 15.2 .. 16.9% | 0.07 .. 0.30 |
| TAIGA | 7.5 .. 8.7% | 0.03 .. 0.18 |
| SNOW | 0.6 .. 0.9% | 0.001 .. 0.05 |

理由は `test/terrain-distribution.test.ts` が自分の 1% 閾値について述べているのと同じである:
**ゲートすべきは欠陥であって今日のノイズではない**。
OCEAN を 0.351 で固定すればシード変更・ストライド変更・意図的な調整すべてで落ち、
やがて緩められ、緩められるテストは読まれなくなる。

捕まえるのは 2 つ: バイオームが 0 に落ちること（F-5）と、
1 つが地図を占領すること（`PLAINS` が**フォールバック**なので、
ルール表が一致しなくなっても例外は飛ばず、草の惑星が出来る）。

### 構造的な半分——バンドと独立で、厳密

`biomeFor` の高度上書きは `classifyBiome` の**上流**にあり、閾値が `seaLevel` を挟むので、
**全柱・全シードで、測定抜きに**次の 2 つの包含が成り立つ:

```
OCEAN          ⊆  海面下
海面下          ⊆  OCEAN ∪ BEACH
```

バンドは通るまで広げられるが、包含は広げられない。
これが `test/terrain-distribution.test.ts` が固定する高度分布と本ファイルを結び付けている。

BEACH が `[seaLevel-2, seaLevel+1]` の**固定幅 4 ブロックの高度帯**であることも主張する。
F-1 で地形を平らでなくしたとき BEACH が 7.1% → 15.9% に増えた
（バイオーム分類は触っていない）その機構であり、
次に BEACH が動いたとき見るべきなのは `BIOME_RULES` ではなくシェイパーだと言うためである。

| テスト名 | 主張 |
| --- | --- |
| ✅ `is wide enough for the SLOWEST climate field, not merely for continentalness` | 320 基準で 25 特徴以上 |
| ✅ `and a narrow window is not: 384 blocks reports biomes that do not exist as missing` | F-5 の再現 |
| ✅ `reaches all 8, including DESERT and SNOW` | ロスターに嘘が無い |
| ✅ `puts every biome inside its measured band` | 消失・占領の両方 |
| ✅ `no column below sea level classifies as a land biome` | 包含（厳密） |
| ✅ `BEACH is a height band, so it tracks the shaper and not the climate` | F-1 の副作用の機構 |

---

<a id="dn-11"></a>
## DN-11 ⬜ `BIOME_SURFACES.underwaterTop` の `GRAVEL` は生成経路から到達不能である

`src/domain/biome.ts` は FLOWER_FOREST / FOREST / JUNGLE / PLAINS / SAVANNA /
SNOW / SWAMP / TAIGA に `underwaterTop: BLOCK.GRAVEL` を定義している。
これは表面材質 API の値としては有効だが、現在の `terrainColumnAt` から
`generateChunk` へ至る生成経路では選ばれない。

通常の水没柱では、`biomeForWithClimate` が地表高を先に分類する:

```
surfaceY <  seaLevel - 2   -> OCEAN
surfaceY <= seaLevel + 1   -> BEACH
```

したがって `surfaceY < seaLevel` の通常地形は OCEAN または BEACH になり、
どちらの `underwaterTop` も `SAND` である。内陸湖は別の湖ノイズで検出されるが、
`src/domain/surface-resolver.ts` は水没した湖盆と湖岸の表面材質を明示的に BEACH として解決するため、
この経路でも水面下の top は `SAND` になる。`TerrainLevels.lakeLevel` は実際に湖水位の
決定へ渡されており、以前の「湖マスクがない」「lakeLevel が未使用」という記述は誤りだった。

`GRAVEL` の定義を削除すると意図の記録を失い、湖盆を気候バイオームの
`underwaterTop` に戻すと現行の表面材質規則を変える。参照実装に対応する公式の内陸湖規則を
このリポジトリの履歴・依存から確認できていないため、推測でどちらにも変更しない。

| テスト名 | 主張 |
| --- | --- |
| ⬜ `an inland lake keeps its climate biome, so underwaterTop is reachable` | 公式の湖盆表面規則を確認した後に追加する |

---

<a id="dn-12"></a>
## DN-12 ✅ バイオーム語彙と kernel 移行境界

`BIOMES` の13種は worldgen が所有する Overworld の気候分類であり、
`CHUNK_BIOMES` の15値はそこへ `NETHER` / `END` を加えたチャンク格納語彙である。
この差は依存パッケージの版差ではなく、分類結果と次元タグを同じ配列で運ぶための
型設計である。kernel の consumer migration を理由に、13種の分類器を15種へ拡張したり、
kernel 側へ biome classifier を複製したりしない。

一方、kernel の移行契約が求める共有値・guard・純粋計算の利用は適用する。
`Dimension` の共有 union / guard と `BlockId` の registry・能力照会は kernel の公開 API
へ寄せる対象で、worldgen は kernel の型を再公開する。`BlockRead`、
`BlockWriteBatch`、`ReadView` は将来の接続境界であり、live chunk state、load/unload、
revision、COW、STM、dirty event、実チャンクへの mutation は worldgen に残す。

ブロック数値は保存・wire の安定性を理由に直接ドキュメントへ固定しない。registry 上の
ID 67 のような個別値も kernel の registry/API を通して扱い、worldgen が意味を再定義しない。
worldgen 固有の13種/15値 biome と kernel の67種 biome の対応表は、生成用語彙と
canonical ID の境界をまたぐため R-W1 / P6 で扱う。現版では対応表を新設しない。

---

<a id="dn-13"></a>
## DN-13 ✅ 川岸は水面へなだらかに下がり、水の無い窪みは biome の地表のままにする

`RIVER` の列だけを水面の下まで削ると、隣の列は元の高さのまま残り、岸が崖になる。
`src/domain/terrain-column.ts` の `resolveTerrainSurfaceValues` は、川の気候帯からの距離を
0（川の縁）から 1（岸の外側）で表し、その 2 乗で元の高さへ戻す。
幅は `src/domain/lake-config.ts` の `RIVER_BANK_NOISE_WIDTH` と
`RIVER_BANK_CONTINENTALNESS_WIDTH` が持つ。

守る条件は 3 つある。

- 川岸の傾きは、元の地形より高い地面も、川の水面の 1 つ上と海面の高いほうより低い地面も作らない。
  湖の窪みは、下げた後の地面から計算する。このため、岸に重なる窪みの底が水面より低くなり、乾いていた列が湖になることがある。
- biome は、下げる前の高さで決める。岸を下げても biome の分布は変わらない。
- `RIVER` の列は、湖ノイズの窪みと重なっても必ず水面より低い。川が途切れない。
  川の水面より低い窪みは、そのまま川底になる。

幅を広げると傾きはなだらかになり、川から遠い列まで下がる。
生成と同じ density の高さで 5 つの種の岸 349 か所を測ると、川に接する土地は、下げる前は中央値で水面の 14 上、最も高い所で 51 上にある。
岸から外へ 24 ブロック歩く間の隣り合う列の段差は、99 パーセンタイルと最大で次のとおり。下げる前の地形では 11 と 16 である。

| 幅（river noise、continentalness） | 段差の 99 パーセンタイル | 段差の最大 | 川から 64〜96 ブロックの乾いた列のうち下がる割合 |
| --- | --- | --- | --- |
| 0.05、0.3 | 8 | 14 | 13% |
| 0.03、0.15（いま） | 9 | 16 | 3% |
| 0.02、0.1 | 10 | 16 | 0% |

湖ノイズの窪みは、高い土地では水面より上で止まる。
湖底の材料（砂）は、窪みの底が水面より低い列にだけ使う。

公開の問い合わせ（`terrainColumnAt`）は、チャンク生成と同じ density の高さから始まり、同じ関数で列を求める。
答えるのは、洞窟、峡谷、構造物、植物を置く前の地面である。
`surfaceHeightAt` は、川岸や湖で下げる前の高さを返す。
村の計画のように生成と同じ地面が要る処理には、`terrainColumnAt` の高さと biome を渡す。

地面の高さが変わると、村などの構造物の置き場所も変わる。平らな土地の条件を満たさなくなった場所からは消え、満たすようになった場所に現れる。

| テスト名 | 主張 |
| --- | --- |
| ✅ `slopes the land down to the river instead of leaving a cliff beside it` | 川に接する乾いた列は水面から 1〜3 の高さ |
| ✅ `keeps every river column under water, even where a lake basin crosses it` | `RIVER` の列は必ず水没する |
| ✅ `gives a basin above the water its own biome surface, not a lake bed` | 水の無い窪みは biome の地表 |
| ✅ `finds water in the same columns as the generated chunks` | density の高さから求めた列と、生成したチャンクで、水のある列が一致する |
| ✅ `resolves a public query and a generated column alike` | 公開の問い合わせと、生成と同じ手順で求めた列が一致する |
| ✅ `reports the height and water of every generated column` | 公開の問い合わせの高さと水の有無が、生成したチャンクのブロックと一致する |
| ✅ `places villagers inside the houses of the generated village` | 公開の問い合わせを渡した村人の計画が、生成された村の家の中に入る |
