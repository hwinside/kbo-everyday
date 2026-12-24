"""Build from saved KBO HTML, offline. Requires beautifulsoup4.
Download PlayerPrize.aspx, GoldenGlove.aspx and SeriesPrize.aspx as <stem>.html
from BASE. Run from repo root: python3 scripts/baseball-qa/build-player-prizes.py DIR YEAR
Review the diff before publishing; do not publish incomplete seasons.
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

from bs4 import BeautifulSoup

BASE = "https://www.koreabaseball.com/Player/Awards/"
DATA = Path("data/baseball-qa")


def require(ok, detail):
    if not ok:
        raise ValueError(detail)


def build(folder, end):
    career = json.loads((DATA / "kbo-career-metrics-through-2025.json").read_text())
    identities = defaultdict(dict)
    for player in career["batter"] + career["pitcher"]:
        identities[player["name"]][player["kboId"]] = player["team"]
    years = list(range(1982, end + 1))
    result = {"through": end, "sources": [], "rows": []}
    for page, header in [("PlayerPrize", "KBO 신인상"), ("SeriesPrize", "KBO 한국시리즈 MVP"),
                         ("GoldenGlove", "지명타자")]:
        html = (folder / (page + ".html")).read_text(encoding="utf-8")
        tables = [t for t in BeautifulSoup(html, "html.parser").select("table")
                  if t.thead and header in " ".join(t.thead.stripped_strings)]
        require(len(tables) == 1, page)
        result["sources"].append(BASE + page + ".aspx")
        rows = tables[0].select("tbody tr")
        require([int(r.td.get_text(strip=True)) for r in rows] == years[::-1], page)
        for row in rows:
            cells = row.select("td")
            year = int(cells[0].get_text(strip=True))
            glove = page == "GoldenGlove"
            require(len(cells) == (9 if glove else 3), (page, year))
            for i, cell in enumerate(cells[1:], 1):
                fields = [s.get_text(strip=True) for s in cell.select("span")]
                step = 2 if glove else 3
                count = (4 if year == 2004 else 3) if glove and i == 7 else 1
                require(len(fields) == step * count and all(fields), (page, year, i))
                if page == "SeriesPrize" and i == 1:  # All-Star, not KS
                    continue
                key = "gg" if glove else "ks" if page == "SeriesPrize" else ["mvp", "rookie"][i-1]
                for j in range(0, len(fields), step):
                    name, club = fields[j:j+2]
                    empty = ((key, year) in {("ks", 1985), ("rookie", 1982)}
                             or (glove and year < 1984 and i == 8))
                    require((name == "-") == (club == "-") == empty, (page, year, i))
                    if not empty:
                        result["rows"].append([key, year, name, club])
    result["ambiguous"] = [[name, pid, team] for name, ids in sorted(identities.items())
                           if len(ids) > 1 for pid, team in sorted(ids.items())]
    require(len(set(map(tuple, result["rows"]))) == len(result["rows"]), "duplicate")
    return result


if __name__ == "__main__":
    data = build(Path(sys.argv[1]), int(sys.argv[2]))
    def encode(value):
        return json.dumps(value, ensure_ascii=False)

    text = "{\n  " + ",\n  ".join(
        encode(k) + ": " + ("[\n    " + ",\n    ".join(map(encode, v)) + "\n  "
                           + "]" if isinstance(v, list) else encode(v))
        for k, v in data.items()) + "\n}"
    (DATA / "kbo-player-prizes.json").write_text(text + "\n", encoding="utf-8")
    print(len(data["rows"]), "winner rows")
