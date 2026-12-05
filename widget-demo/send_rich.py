#!/usr/bin/env python3
"""Отправляет карточку товара как Rich Message (Bot API 10.4: sendRichMessage).

Запуск:
  BOT_TOKEN=... CHAT_ID=@мой_канал_или_id python3 send_rich.py
  python3 send_rich.py --dry     # только показать, что отправится

Бот должен быть админом канала (если CHAT_ID — канал).
Фото: прямые HTTPS-ссылки на картинки или file_id.
"""
import json, os, sys, urllib.request

PRODUCT = {
    "title": "Шарф Burberry",
    "desc": "Чёрный шарф, отличное состояние, очень мягкий.",   # тестовый текст
    "price": "999 000 UZS",
    "category": "👜 Аксессуары",
    "city": "Full Hause",
    "photos": [  # заменить на свои фото (HTTPS-URL или file_id)
        "https://example.com/scarf1.jpg",
        "https://example.com/scarf2.jpg",
        "https://example.com/scarf3.jpg",
    ],
    "open_url": "https://t.me/YOUR_BOT",      # «Открыть объявление»
    "all_url": "https://t.me/YOUR_CHANNEL",   # «Все объявления»
}

def build(p):
    imgs = "".join(f'<img src="tg://photo?id=p{i}"/>' for i in range(len(p["photos"])))
    html = f"""<tg-collage>{imgs}</tg-collage>
<h2>{p['title']}</h2>
<p>{p['desc']}</p>
<table bordered>
<tr><td>💲 Цена</td><td><b>{p['price']}</b></td></tr>
<tr><td>🗂 Категория</td><td>{p['category']}</td></tr>
<tr><td>📍 Город</td><td>{p['city']}</td></tr>
</table>
<tg-button-row align="center"><tg-button type="url" style="success" url="{p['open_url']}">👁 Открыть объявление</tg-button></tg-button-row>
<tg-button-row align="center"><tg-button type="url" style="primary" url="{p['all_url']}">🏪 Все объявления</tg-button></tg-button-row>"""
    media = [{"id": f"p{i}", "media": {"type": "photo", "media": u}} for i, u in enumerate(p["photos"])]
    return {"html": html, "media": media}

def main():
    payload = {"chat_id": os.environ.get("CHAT_ID", "@YOUR_CHANNEL"), "rich_message": build(PRODUCT)}
    if "--dry" in sys.argv:
        print(json.dumps(payload, ensure_ascii=False, indent=2)); return
    token = os.environ["BOT_TOKEN"]
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendRichMessage",
        json.dumps(payload).encode(), {"Content-Type": "application/json"})
    try:
        print(urllib.request.urlopen(req).read().decode())
    except urllib.error.HTTPError as e:
        print(e.read().decode()); sys.exit(1)

main()
