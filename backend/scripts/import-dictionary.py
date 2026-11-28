# -*- coding: utf-8 -*-
"""把 MH_ALL 词典（docx）导入 dictionary_entries —— 标准词典的"数据重建"工具。

为什么需要它
    「查词」面板里「标准词典」这一路的数据只存在 backend/data/app.db 里，而
    backend/data/ 被 backend/.gitignore 排除了。换一台机器、或部署到服务器时如果没把
    app.db 一起带过去，dictionary_entries 就只剩建表时灌进去的十几条内置语料 ——
    接口不报错，只是"什么都查不到"，前端看起来就是"词典功能坏了"。
    这个脚本让你在任何有 Python 3 的机器上，用仓库里那份 docx 把数据重建出来。

用法
    python3 backend/scripts/import-dictionary.py
    python3 backend/scripts/import-dictionary.py --db /path/app.db --docx /path/MH_ALL.docx

做了什么
    1. 建表 / 补列：headword phonetic meaning pos tags source ipa cyrillic examples
    2. 清掉 source in ('builtin','MH_ALL') 的旧数据（内置语料一起清，避免重复）
    3. 流式解析 docx（document.xml 上百 MB，不能整个读进内存）
    4. 从释义里抽「蒙文例句 + 中文译文」写进 examples（前端"详细信息"里显示）
    5. 打印条数 —— 重启后端时启动日志里的 [dict] 标准词典 N 条 应该和这里一致

解析规则是从 .verify/import-mh.py、.verify/extract-examples.py 原样搬过来的（那两份
脚本把现在的库灌出来过），只把写死的 C:\\Users\\Acer\\... 换成了相对仓库的路径。
"""
import argparse
import json
import re
import sqlite3
import sys
import time
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[2]  # backend/scripts/ -> 项目根
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"

# ── docx 词条的解析规则 ──────────────────────────────────────────────
# 注意：拼正则字符类时要用「不带方括号」的字符集（MWC/LATC/CYRC），
# 否则内层 [] 会提前闭合外层字符类（上一版音标全空就是这个原因）。
MWC = "\u1800-\u18af\u202f"
LATC = "A-Za-z_'\u2019\\-"
CYRC = "\u0400-\u04ff"
HANC = "\u4e00-\u9fff\u3000-\u303f\uff00-\uffef"

MW, LAT, CYR, HAN = ("[" + x + "]" for x in (MWC, LATC, CYRC, HANC))
PAREN = r"(?:[ \u202f]*\([^)]*\))?"
HEAD = MW + "+" + PAREN + "(?:[ \u202f]+" + MW + "+" + PAREN + ")*"
TRAN = LAT + "+" + PAREN + "(?:[ \u202f\\-]+" + LAT + "+" + PAREN + ")*"
ENTRY = re.compile(r"^(%s)[ \u202f]*(%s)\s*(?:/(\d+))?\s*(.*)$" % (HEAD, TRAN), re.S)
IPARE = re.compile(
    r"^(?:\\([^)]*\\))?" + PAREN + r"[ \u202f]*(?:/\d+)?[ \u202f]*([^" + CYRC + HANC + "\u3014\u3015]+)"
)
POSRE = re.compile(r"〔([^〕]*)〕")

# ── 例句抽取 ────────────────────────────────────────────────────────
MNRUN = re.compile("[" + MWC + "][" + MWC + " \u200b]*")
STRIP = " ：:，,。.；;"


def clean(s):
    return re.sub(r"\s+", " ", s).strip()


def extract_examples(meaning):
    """释义里的形态：〈口〉好的，不错的：ᠮ… 说得不错；ᠮ… 好了，好了；…
    即「蒙文句 + 中文译文」用 ；或 。 分隔。"""
    out = []
    for chunk in re.split(r"[；;。]", meaning or ""):
        chunk = chunk.strip()
        if not chunk:
            continue
        m = MNRUN.search(chunk)
        if not m:
            continue
        mn = chunk[m.start():m.end()].strip()
        after = chunk[m.end():].strip(STRIP)
        before = chunk[:m.start()].strip(STRIP)
        zh = after or before
        # 太短的蒙文串多半是词形本身，不是例句
        if len([c for c in mn if "\u1800" <= c <= "\u18af"]) < 4:
            continue
        out.append({"mn": mn, "zh": zh})
        if len(out) >= 8:
            break
    return out


def find_docx(explicit):
    if explicit:
        p = Path(explicit)
        if not p.exists():
            sys.exit("[X] 找不到词典文件：%s" % p)
        return p
    src = ROOT / "front" / "src"
    hits = sorted(src.glob("MH_ALL*.docx")) if src.is_dir() else []
    if not hits:
        sys.exit(
            "[X] 没找到 MH_ALL 词典 docx。\n"
            "    用 --docx 指定路径，或把它放到 %s（文件名以 MH_ALL 开头）。" % src
        )
    return hits[0]


def ensure_columns(con):
    cols = [r[1] for r in con.execute("PRAGMA table_info(dictionary_entries)")]
    for col in ("ipa", "cyrillic", "examples"):
        if col not in cols:
            con.execute("ALTER TABLE dictionary_entries ADD COLUMN %s TEXT" % col)
            print("  补列：dictionary_entries + %s" % col)


def import_docx(con, docx):
    """流式解析 docx 并写入。返回 (导入条数, 没解析出来的段落数)。"""
    batch = []

    def flush():
        if not batch:
            return
        con.executemany(
            "INSERT INTO dictionary_entries "
            "(headword, phonetic, ipa, cyrillic, meaning, pos, tags, source) "
            "VALUES (?,?,?,?,?,?,?,?)",
            batch,
        )
        con.commit()
        batch.clear()

    total, skipped = 0, 0
    t0 = time.time()
    with zipfile.ZipFile(docx) as z, z.open("word/document.xml") as f:
        for _event, elem in ET.iterparse(f, events=("end",)):
            if elem.tag != W + "p":
                continue
            text = clean("".join(t.text or "" for t in elem.iter(W + "t")))
            elem.clear()
            if not text:
                continue
            m = ENTRY.match(text)
            if not m:
                skipped += 1
                continue
            head, translit, _num, rest = m.groups()
            mi = IPARE.match(rest)
            ipa = clean(mi.group(1)) if mi and mi.group(1) else ""
            body = rest[len(mi.group(0)):] if mi else rest
            mc = re.search(CYR + "+", rest)
            cyr = mc.group(0) if mc else ""
            body = re.sub(r"^[ \u202f]*" + CYR + r"+[ \u202f]*", "", body)
            while body.startswith("〔"):
                end = body.find("〕")
                if end < 0:
                    break
                body = body[end + 1:].lstrip()
            body = re.sub(r"^[ \u202f\\-]*" + CYR + r"+[ \u202f]*", "", body)
            body = re.sub(r"^[ \\u202f]*[\\-]" + LAT + r"+[ \\u202f]*", "", body)
            batch.append(
                (
                    head,
                    translit or None,
                    ipa or None,
                    cyr or None,
                    (clean(body) or clean(rest))[:4000],
                    "、".join(POSRE.findall(rest)) or None,
                    None,
                    "MH_ALL",
                )
            )
            total += 1
            if len(batch) >= 500:
                flush()
                if total % 20000 == 0:
                    print("  已导入 %d 条（%.0fs）" % (total, time.time() - t0), flush=True)
    flush()
    return total, skipped


def main():
    ap = argparse.ArgumentParser(description="把 MH_ALL 词典 docx 导入 dictionary_entries")
    ap.add_argument(
        "--db",
        default=str(ROOT / "backend" / "data" / "app.db"),
        help="SQLite 数据库路径（默认 backend/data/app.db）",
    )
    ap.add_argument("--docx", default=None, help="MH_ALL 词典 docx；默认在 front/src 下自动找")
    args = ap.parse_args()

    db_path = Path(args.db).expanduser().resolve()
    docx = find_docx(args.docx)
    print("数据库  : %s" % db_path)
    print("词典文件: %s" % docx)
    if not db_path.exists():
        print("  （数据库文件还不存在，会新建一个空库；其它表由后端启动时建）")

    db_path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(db_path))
    con.execute(
        """CREATE TABLE IF NOT EXISTS dictionary_entries (
             id       INTEGER PRIMARY KEY AUTOINCREMENT,
             headword TEXT NOT NULL,
             phonetic TEXT,
             meaning  TEXT NOT NULL,
             pos      TEXT,
             tags     TEXT,
             source   TEXT NOT NULL DEFAULT 'builtin'
           )"""
    )
    con.execute("CREATE INDEX IF NOT EXISTS idx_dict_head ON dictionary_entries(headword)")
    ensure_columns(con)

    # 内置语料 / 上一次导入的数据都清掉，避免重复堆积
    con.execute("DELETE FROM dictionary_entries WHERE source IN ('builtin','MH_ALL')")
    con.commit()

    total, skipped = import_docx(con, docx)
    print("导入完成：%d 条（%d 段没解析出来，正常会有一批页眉/说明段）" % (total, skipped))

    n_ex, sum_ex = 0, 0
    for rid, meaning in con.execute("SELECT id, meaning FROM dictionary_entries").fetchall():
        ex = extract_examples(meaning)
        if ex:
            sum_ex += len(ex)
            n_ex += 1
            con.execute(
                "UPDATE dictionary_entries SET examples = ? WHERE id = ?",
                (json.dumps(ex, ensure_ascii=False), rid),
            )
    con.commit()

    rows = con.execute("SELECT COUNT(*) FROM dictionary_entries").fetchone()[0]
    print("例句：%d / %d 条词条带例句，共 %d 句" % (n_ex, rows, sum_ex))
    print("现在 dictionary_entries 共 %d 条 —— 重启后端，启动日志应显示 [dict] 标准词典 %d 条" % (rows, rows))
    con.close()


if __name__ == "__main__":
    main()
