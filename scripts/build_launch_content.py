"""Build an offline editorial draft from public, fictional examples. Never publish."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def build():
    source = ROOT / "apps/web/app/sny/topics.json"
    output = ROOT / "output/launch"
    output.mkdir(exist_ok=True, parents=True)
    topics = json.loads(source.read_text(encoding="utf-8"))
    lines = ["# Sonnic · 20 коротких выпусков", "",
        "Черновики для редакторской проверки. Ведущая — виртуальный персонаж. Все сюжеты вымышлены.",
        "[Описание ведущей](../../docs/AVATAR.md) · [Портрет](avatar/portrait.png) · [В полный рост](avatar/full-length.png)", "",
        "Не представлять ведущую врачом или психологом. Перед публикацией проверить условия площадки и маркировку. До открытия личного ввода использовать только вымышленные истории.", "",
        "Снимать вертикально. В начале оставить место для вопроса в субтитрах. После примера дать секунду на размышление. В конце показать мобильную форму без персональных данных.", "",
        "## Ссылки для проверки источников", ""]
    for channel in ["vk","ok","rutube","dzen","direct"]:
        lines.append(f"- [{channel}](https://sonrazbor.ru/bridge?utm_source={channel})")
    for number, item in enumerate(topics,1):
        lines.extend(["", f"## {number:02d}. {item['title']}", "",
            f"Представьте такой сон. {item['scene']}", "", item["meaning"], "",
            item["question"], "", "В Sonnic можно посмотреть бесплатный пример разбора. Ссылка под видео.", "",
            f"Материал для редактора — /sny/{item['slug']}"])
    (output / "episodes.md").write_text("\n".join(lines)+"\n", encoding="utf-8")


if __name__ == "__main__":
    build()
