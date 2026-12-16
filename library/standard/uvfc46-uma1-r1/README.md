# UVFC46-UMA1-R1 · FC/APC

![UVFC46 R1 俯视图](rendering/b6af10a407f616f40bdc79497408e03a65a86dc0b69259d8d657327834b5cdce.svg)

光纤耦合类，Tier 2 手调准直选项。套件使用 [LBTEK ADFCA-4.6-APC](https://www.lbtek.com/product/986)、[UTAD-12](https://www.lbtek.com/product/405)、[MT-AM1S5](https://www.lbtek.com/product/1258)、现有 UMA1-R10 与 H25 柱。转接板及定位孔不变。完整配套数量见[套件记录](records/uvfc46-uma1-r1.json)。

以柱底中心为原点，四个 M6 孔在 X、Y 各 ±12.5 mm 处。名义出光方向为 +Y。筒口基准在 (0.056618, 4.5, 62.5) mm，4.8 mm 通光口径。调焦孔朝上，保留顶部操作空间与后端尾纤空间。预检的几何包络未覆盖全行程。光源默认关闭。

从本体根目录执行以下命令。在示例板上，安装基准位于 (100, 75) mm。输入坐标表示光口中心，替换其他器件后需重新核对落孔与光路。

```sh
python3 -B hksop.py catalog build --design-only
echo '{"id":"uv","primitive":"fiber_port","kitId":"uvfc46-uma1-r1","xMm":100.056618,"yMm":79.5,"outDirDeg":90,"nominalAxisHeightMm":62.5,"wavelengthNm":399}' | python3 -B hksop.py design resolve -
```

369 nm 或 399 nm 分别调焦。反向耦合只模拟到达端口，须按实际光纤复核模场、数值孔径、保偏轴、连接器与耦合效率。未验证双色同焦、实物装配或调焦全行程。公开包提供布局、名义光口、BOM、来源和俯视图。原厂图模和总装 STEP 需另行取得。工程评审阶段，未放行制造。

## English

Secondary manually focused UV collimator for FC/APC. Use the kit ID above to select it explicitly, with the optical port as the placement datum. Review 369 nm and 399 nm separately and refocus for each wavelength. Reception is idealized. Coupling efficiency, polarization extinction, simultaneous dual-line operation, travel and physical fit remain unverified. The public package contains nominal layout data and a top view. Vendor drawings and assembly CAD are excluded.
