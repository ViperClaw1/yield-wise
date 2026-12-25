# Диагностика Ingest onboard

Ветка для прогона первой партии — `pilot-50/onboard-diagnostics`. Она создана от `origin/main`. Рабочие изменения планировщика и скрейпера в партию не входят.

## Первая партия

Для диагностики взяты позиции 4–9 вкладки «Пилот 50» в порядке таблицы. Позиции 1–3 уже работают в пилоте. Интервалы рассчитаны по штатам головных офисов из аудита и таблице зон в CLI. Они относятся к зимнему времени и ограничены общим окном 03:00–11:00 UTC. Для всей партии общее окно — **06:00–11:00 UTC**. На запуск оставляем запас до его закрытия.

| № | Банк | `institution` | URL для прогона или сверки | Окно UTC |
|---|---|---|---|---|
| 4 | EverBank | `fdic:34775` | [CD](https://www.everbank.com/banking/cd). До повторного запуска сверить состояние ревью 15 и версию прежнего прогона. В таблице указано, что старое ревью следует отклонить. Решение по ревью принимает владелец. | 03:00–11:00 |
| 5 | Live Oak Bank | `fdic:58665` | [Personal Savings](https://www.liveoak.bank/personal-savings/) из таблицы. | 03:00–11:00 |
| 6 | Toyota Financial Savings Bank | `fdic:57542` | [Savings & CDs](https://www.toyotabank.com/content/tmcc-tfsb/us/en/savings---cds.html) из таблицы. Проверить доступный APY в HTML или JSON-LD, если на странице есть ссылка на PDF. | 06:00–11:00 |
| 7 | Popular Bank | `fdic:34967` | [Savings](https://www.popularbank.com/savings/) из таблицы. Для [Popular Direct CDs](https://www.populardirect.com/products/cds/) сначала сверить привязку к CERT. | 03:00–11:00 |
| 8 | Customers Bank | `fdic:34444` | [CD](https://www.customersbank.com/cds/) из таблицы. | 03:00–11:00 |
| 9 | Axos Bank | `fdic:35546` | [Axos ONE](https://www.axosbank.com/personal/bank/axos-one) — найденный вариант для пустой ячейки. До запуска сверить назначение страницы и условия APY. | 06:00–11:00 |

[Исходная вкладка](https://docs.google.com/spreadsheets/d/1JRUsz2IvO9GKl8-58ZubD2RURUo1EM4NmjrZCXJ2pFY/edit#gid=2011135651)

## Условия запуска

1. Согласовать с владельцем запуск и целевую Supabase. Текущий workflow читает параметры подключения из секретов репозитория и может записать и активировать конфигурацию. Выбор отдельной ветки сам по себе базу не изолирует.
2. После переноса ветки выбрать её в [Ingest onboard](https://github.com/ViperClaw1/yield-wise/actions/workflows/ingest-onboard.yml). Для каждого прогона передать один FDIC ID и явно выбранный URL. При пустом URL CLI возьмёт последнюю подходящую запись survey, которая может вести на другую страницу.
3. Для каждого результата записать время, URL прогона, ID банка, число продуктов, `failures` и номер `review` или `config`. После активации искать публикацию в отдельном ночном `bank-rates`.

## Запуск через планировщик Windows

[CSV первой партии](onboard-first-batch.csv) содержит все шесть предложенных URL. Перед регистрацией задачи сверить условия для EverBank и Axos или убрать их из передаваемого CSV. Из корня репозитория проверьте план с нужной датой, например:

```powershell
pwsh -File tools/schedule-onboard.ps1 -Mode Plan -BatchPath docs/runbooks/onboard-first-batch.csv -AtUtc '2026-12-25T06:15:00Z'
```

После согласования прогона и базы с владельцем используйте ту же команду с `-Mode Register`. Скрипт проверит права GitHub и наличие удалённой ветки, затем создаст задачу на выбранную дату. Если CSV изменится после регистрации, скрипт остановится до отправки. На момент запуска компьютер должен быть включён, а пользователь, под которым зарегистрирована задача и настроен GitHub CLI, должен оставаться в системе.

Ссылки на принятые прогоны пишутся в `test-results/onboard-YYYYMMDD-HHMMSS.jsonl`. Если отправка прервётся, сверить этот файл с Actions перед повтором. Повтор той же задачи не отправит уже начатую партию заново.

## Как читать результат

| Что видно в журнале | Что произошло |
|---|---|
| `review=N products=0 failures=unsupported:...` | Создана запись на ревью, пригодные продукты на проверенном URL не извлечены. Так было у [Wells Fargo](https://github.com/ViperClaw1/yield-wise/actions/runs/51291055135) и [BOK Financial](https://github.com/ViperClaw1/yield-wise/actions/runs/51294050795). |
| `review=N products=14 failures=config_invalid` | Продукты распознаны, конфиг не прошёл валидацию. Так было у [Rockland Trust](https://github.com/ViperClaw1/yield-wise/actions/runs/51285096508). |
| `review=N products=13 failures=none` | Продукты извлечены, предложение отправлено на ревью. Так было у [EverBank](https://github.com/ViperClaw1/yield-wise/actions/runs/51271138696). Конкретную причину удержания проверять в записи ревью. |
| `automated config=N` | Конфиг активирован автоматически. Публикация продуктов проверяется по следующему `bank-rates`. |
| `outside window` или `held reason=...` | CLI завершил попытку до формирования предложения. Причину искать в строке ошибки. При CAPTCHA дальнейшие запросы к этому URL прекращаются. |

Предварительные выводы основаны на коде и журналах от 23 декабря 2026 года. Новый прогон партии не выполнялся.
