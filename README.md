# Перевал / Pereval — a city map of AI agents

**English** · [Русский](#русский)

Pereval is a browser-based 2D city that turns AI coding-agent telemetry into something you can walk
through. Every project becomes a building, every chat becomes a character, and the workflow stations
inside a building show where an agent is in its task. Roads leaving the city stand for external
channels: the editor, the GitHub API, and the internet.

The bundled dataset is **fictional demo data**. It contains no real projects, domains, chat messages,
or account details. The interface itself is in Russian; this README is bilingual.

![Pereval city map](docs/screenshot.png)

## Quick start

Requires Node.js **22.18+**.

```shell
npm ci
npm run dev
```

Open the URL printed by Vite. For a static build:

```shell
npm run build
npm exec vite preview
```

The build uses a relative base, so the `dist/` output can be hosted from a subdirectory (for example,
GitHub Pages).

## What you see

- **Buildings** are projects. Their footprint and number of floors grow with the number of Copilot
  sessions and tokens recorded for the project.
- **Characters** are chats. A character carries the badge of the model family used by the chat and
  walks a conditional route between stations (intake, desk, review, archive, memory, residence).
- **Roads** are external channels. Cars appear when the live feed reports tool activity.
- **Zoom** from 100% to 800%, drag the map, and click a building, agent, road, or station to inspect it.
- The **demo mode** plays a small scripted snapshot; the live mode described below is optional.

## Data files

| File | Purpose |
| --- | --- |
| `src/world.json` | City grid, roads, building slots, project profiles and colors, road labels, agent names. |
| `src/insights.json` | Snapshot of projects and sessions used by the demo. |
| `src/simulation.ts` | Turns the snapshot and the city layout into buildings, agents, and routes. |
| `src/Map.tsx`, `src/CityTerrain.tsx` | Rendering of the city, buildings, agents, and transport. |

To regenerate the snapshot from a local Copilot Insights database:

```shell
python scripts/export_insights.py --out src/insights.json
```

The script opens the database read-only and does not send anything over the network.

## Optional live mode (local only)

The development server can additionally read local Copilot data and talk to the VS Code Agent Host:

- `scripts/export_insights.py` builds a snapshot from the Copilot Insights SQLite index.
- `scripts/localActivity.ts` tails recent `events.jsonl` files from `~/.copilot/session-state`.
- `scripts/agentHostBridge.ts` connects to the local VS Code Agent Host socket so the map can answer
  permission prompts and send chat messages.

These routes exist only in `npm run dev`. They are restricted to loopback requests with the
`X-Jarvis-Local: 1` header and a same-origin check, and the dev server binds to `127.0.0.1`.
**Never expose the dev server to a network or the internet.** Without the local services the map
falls back to the bundled snapshot and remains fully viewable.

`scripts/localActivity.ts` uses `node:sqlite`, so the Node.js version must be 22.18 or newer.

## Project structure

```text
src/            React application and simulation logic
public/assets/  Kenney sprites and model logos
scripts/        Snapshot exporter and local VS Code bridges
test/           Node and Python tests
vite.config.ts  Vite config plus local-only API plugins
```

## Tests

```shell
npm test
python -B -m unittest discover -s test -p "test_insights.py"
```

## Privacy

The demo snapshot in this repository was written by hand and is entirely fictional. Live mode reads
only files already present on your machine; this project does not upload telemetry or chat contents.
The UI stores an optional live-feed URL in the browser's `localStorage`; it is never sent anywhere else.

## Attribution and licenses

- Capitol icon — Lorc, [game-icons.net](https://game-icons.net), CC BY 3.0.
- Racing Pack and city tiles — [Kenney](https://www.kenney.nl), CC0.
- Model logos — [LobeHub Icons](https://github.com/lobehub/lobe-icons), MIT; see
  `public/assets/models/LICENSE.txt`.
- Project code — MIT; see `LICENSE`.

---

## Русский

[English](#перевал--pereval--a-city-map-of-ai-agents) · **Русский**

«Перевал» — двумерный город в браузере, который показывает работу ИИ-агентов. Каждый проект
становится зданием, каждый чат — персонажем, а станции внутри здания показывают этап задачи. Дороги,
уходящие из города, обозначают внешние каналы: редактор, GitHub API и интернет.

В репозитории лежит **вымышленный демонстрационный снимок**: реальных проектов, доменов, переписки и
данных аккаунта в нём нет. Интерфейс приложения на русском языке, README — на двух языках.

## Быстрый старт

Нужен Node.js **22.18+**.

```shell
npm ci
npm run dev
```

Откройте адрес, который выведет Vite. Статическая сборка:

```shell
npm run build
npm exec vite preview
```

Сборка использует относительный base, поэтому каталог `dist/` можно разместить в подпапке (например,
на GitHub Pages).

## Что видно на карте

- **Здания** — проекты. Размер и число этажей растут вместе с числом сессий и токенов Copilot.
- **Персонажи** — чаты. Значок показывает семейство модели, а маршрут ведёт между станциями
  «Доска задач», «Рабочий стол», «Проверка», «Архив», «Память» и «Жильё».
- **Дороги** — внешние каналы. Машины появляются, когда живая лента сообщает об активности
  инструментов.
- **Масштаб** — от 100% до 800%; карту можно перетаскивать, а щелчок по зданию, агенту, дороге или
  станции открывает подробности.
- **Деморежим** проигрывает небольшой подготовленный снимок; живой режим ниже — необязательный.

## Файлы данных

| Файл | Назначение |
| --- | --- |
| `src/world.json` | Сетка города, дороги, места под здания, профили и цвета проектов, подписи дорог, имена агентов. |
| `src/insights.json` | Снимок проектов и сессий для демонстрации. |
| `src/simulation.ts` | Превращает снимок и планировку в здания, агентов и маршруты. |
| `src/Map.tsx`, `src/CityTerrain.tsx` | Отрисовка города, зданий, агентов и транспорта. |

Пересобрать снимок из локальной базы Copilot Insights:

```shell
python scripts/export_insights.py --out src/insights.json
```

Скрипт открывает базу только для чтения и ничего не отправляет в сеть.

## Необязательный живой режим (только локально)

Dev-сервер умеет дополнительно читать локальные данные Copilot и общаться с Agent Host в VS Code:

- `scripts/export_insights.py` собирает снимок из индекса Copilot Insights в SQLite;
- `scripts/localActivity.ts` дочитывает свежие журналы `events.jsonl` из `~/.copilot/session-state`;
- `scripts/agentHostBridge.ts` подключается к локальному сокету Agent Host, чтобы карта могла
  отвечать на запросы разрешений и отправлять сообщения в чат.

Эти маршруты существуют только в `npm run dev`. Они доступны лишь для loopback-запросов с заголовком
`X-Jarvis-Local: 1` и проходят проверку same-origin, а сам сервер слушает `127.0.0.1`.
**Не выставляйте dev-сервер в сеть или интернет.** Без локальных сервисов карта показывает встроенный
снимок и остаётся полностью работоспособной.

`scripts/localActivity.ts` использует `node:sqlite`, поэтому нужен Node.js 22.18 или новее.

## Структура проекта

```text
src/            приложение на React и логика симуляции
public/assets/  спрайты Kenney и значки моделей
scripts/        экспорт снимка и локальные мосты к VS Code
test/           тесты на Node и Python
vite.config.ts  конфигурация Vite и локальные API-плагины
```

## Проверки

```shell
npm test
python -B -m unittest discover -s test -p "test_insights.py"
```

## Приватность

Демонстрационный снимок в репозитории написан вручную и полностью вымышлен. Живой режим читает
только файлы, которые уже есть на вашей машине; проект не отправляет телеметрию и содержимое чатов.
Адрес живой ленты (если вы его вводите) хранится в `localStorage` браузера и больше никуда не уходит.

## Атрибуция и лицензии

- Иконка капитолия — Lorc, [game-icons.net](https://game-icons.net), CC BY 3.0.
- Racing Pack и тайлы города — [Kenney](https://www.kenney.nl), CC0.
- Значки моделей — [LobeHub Icons](https://github.com/lobehub/lobe-icons), MIT; см.
  `public/assets/models/LICENSE.txt`.
- Код проекта — MIT; см. `LICENSE`.
