# Send to Maslife: putting a chat plan on the calendar

Keith plans in chat ("plan the 23rd to 26th") and says **"send to Maslife"** when happy. Needs backend v9 (v11 for snacks).

1. `inbox.py plan 2026-12-23 2026-12-26` before planning. Shows each day's meals, who's eating, away days, targets,
   every-day items (coffee), and recipes with calories and macros per `unit`.
2. Plan in chat. Point out days that already have something planned. For new recipes, run `check` before quoting numbers:
   it works out USDA nutrition and saves nothing.
3. On "send to Maslife", run `inbox.py send plan.json`.
   - `sent: true`: done. Tell Keith what was saved and what was replaced.
   - `sent: false`: **nothing was saved.** List every conflict in one message ("Thu dinner: swap Salmon for Chili?") and ask
     which to swap. Then send again: add `was` to each swap he agreed to, and drop the meals he wants to keep.
     Never add `was` for a swap he hasn't agreed to. If he already named it ("replace Thursday's salmon"), that is his yes.

**Every-day items** (`everyDay` in `plan`: Keith's and Leigh Ann's coffee) already count in the app. Add them to the totals you quote,
but don't send them as meals. Don't put a recipe tagged `drink` in the breakfast slot; it would take the place of breakfast.
To skip one on a day, they tap the coffee in that day on the Plan page. `everyDay` doesn't show single-day skips.

## plan.json
```
{"meals":[
  {"date":"2026-12-23","meal":"dinner","recipe":"r1","portions":{"keith":1.5,"la":1.25,"<child id>":1},"note":"high protein"},
  {"date":"2026-12-24","meal":"lunch","recipe":"leftovers"},
  {"date":"2026-12-24","meal":"dinner","recipe":"new1","was":"r7"}],
 "newRecipes":[{"key":"new1", ...recipe shape from INBOX.md...}],
 "days":[{"date":"2026-12-25","away":true},{"date":"2026-12-26","eaters":["keith","la"]}]}
```
- `meal`: breakfast, lunch, dinner or snack. Dates: today to 5 weeks out. `days` and `newRecipes` are optional.
- `recipe`: an id from `plan`, a `newRecipes` key, `leftovers` (lunch only, from the dinner the night before) or `clear` (empty the slot).
  An empty lunch shows as last night's leftovers anyway, for the adults only: kids don't get leftovers, so ask about or plan their lunch separately. For a dinner from earlier in the week, use its recipe id; shopping then covers it.
- `portions`: in the recipe's `unit`, by person id from `plan`. Send them, so the calendar matches the numbers you quoted;
  otherwise the app picks portions from targets.
- **Snacks** (backend v10 or later): one per day. `recipe` is a recipe id, a new recipe tagged `snack`, or a `food:` id from `snackFoods` in `plan`.
  `portions` says who it's for: anyone not listed doesn't get it, so `{"la":1}` is only Leigh Ann. Without portions everyone gets 1.
- `was`: the recipe id being replaced (`now.recipe` in the conflict), or `"away"` to plan a day marked away.
- Conflict `why`: `planned` (swap?), `away` (still away?), `logged` (already eaten or adjusted; change it in the app, can't be sent).

Meals arrive as planned, not suggestions, because they were agreed in chat; they then count as eaten on the day.
New recipes go in the book as approved, and planning a draft approves it. A new recipe with a name already in the book uses that one,
so sending twice is safe: the same plan changes nothing. A week's shopping list is built once with Build on the Shop tab; after that it follows the plan and recipe changes each time Shop is opened.

## Ready-made foods (H-E-B Meal Simple and the like)
Add them to `recipes-seed.json` as a one-ingredient recipe tagged `convenience`: calories and macros for the whole package in
`label_nutrition`, `unit` "package", and "ready-made" in `item` so portions show the package weight. The backend ignores `label_nutrition`,
so a ready-made food sent with `inbox.py send` gets USDA stand-in numbers until Keith taps Update on the Recipes tab; give the seed entry
`rev` 2 so that Update is offered.

## Changing a recipe already in the book
Edit it in `recipes-seed.json` and raise `rev`. If Keith asked for that change, also set `"auto": true`: the app then applies it by itself
the next time it opens. Without it, nothing changes until he taps Update on the Recipes or Shop tab. `auto` replaces the saved recipe, so first compare
it with `inbox.py context RECIPE_ID` and carry over anything edited by hand in the app.
