// ============================================================
// MASLIFE BACKEND · v11 · 2026-12-25 22:30 CT
// v11: recipes can hold a short description, and new recipes come with one. Includes everything in v10.
//     New columns are now added on their own after an update. No need to run setupTriggers again.
// v10: snacks. Plans sent from chat can include a snack for each day, from the recipe book or your saved
//     foods, and say who it's for. No need to run setupTriggers again.
// v9: "Send to Maslife": Claude can read the calendar and send a plan you agreed on in chat
//     (planView, planSend). It never replaces a planned meal unless the swap was named, and never
//     touches past days or meals already logged. No need to run setupTriggers again.
// v8: nutrition also searches USDA's survey foods (rice paper and other everyday items) when the
//     basic lists have no full match. Claude can correct its own drafts until someone approves them.
//     No need to run setupTriggers again.
// v7: fixes "Lock timeout" when loading recipes (saves are grouped and only touched rows are
//     rewritten; a busy Sheet no longer fails a nutrition lookup). New "Send to Claude"
//     inbox: Inbox tab, file uploads, and a separate limited CLAUDE_KEY that can only read the
//     inbox + recipe book and add DRAFT recipes. Run setupTriggers once after pasting
//     (adds the Inbox tab and creates CLAUDE_KEY in Script Properties).
// v6: plan-first redesign. New Days tab (who's eating, travel days); recipe steps
//     carry ingredient amounts ({1} tokens the app fills in, scaled); imports from
//     YouTube videos and "describe a dish"; healthier-version and new-recipe-ideas
//     actions; weekly planner covers breakfast + dinner for each eater.
//     Run setupTriggers once after pasting (adds the new tab and columns).
// v5: Withings callback is now the Maslife app itself (https://kmaslin.github.io/Maslife/)
//     because Withings can't verify Apps Script addresses; the app hands the code to
//     the new withingsExchange action. WITHINGS_CALLBACK property no longer needed.
// v4: Withings sync. Each person connects their own Withings account once
//     (Settings in the app); weigh-ins, body fat and muscle mass sync hourly
//     plus a "Sync now" button. Needs Script Properties WITHINGS_CLIENT_ID and
//     WITHINGS_SECRET, and setupTriggers run once more (adds the hourly sync).
// v3: every tab stored as plain text (Sheets no longer turns times like
//     07:30 or timestamps into dates); addWeight action for an Apple Health
//     Shortcut; responses also report the version as "script".
// v2: USDA lookups run in parallel (much faster recipe import); zero-calorie
//     items (salt, water…) never get a wrong match; grams = amount actually
//     used (drained cans, trimmed meat); USDA match must share a key word.
// v1: first release. Bound to the "Maslife Backend" Google Sheet.
// - Passcode-protected JSON API for the GitHub Pages app (reads + writes)
// - Gemini: recipe from photo/text/URL, plate-photo portion estimate,
//   nutrition-label read, "I had…" text logging, weekly meal-plan ideas
// - USDA FoodData Central nutrition (Gemini only estimates grams;
//   calories/protein are calculated here from USDA numbers)
// - Weekly backup copy to "Maslife Backups" in Drive
// Script Properties needed (Project Settings → Script Properties):
//   APP_PASSCODE  – the app's login passcode (required)
//   GEMINI_KEY    – your paid Gemini key (same one as the other apps)
//   USDA_KEY      – free key from fdc.nal.usda.gov/api-key-signup
//   GEMINI_MODEL  – optional override, e.g. gemini-3.6-flash
//   CLAUDE_KEY    – made by setupTriggers; lets Claude use the inbox and the meal calendar only
// ============================================================
var SCRIPT_VERSION = 'v11 · 2026-12-25 22:30';

// ---------- schema (matches the Sheet; ensureSchema() adds anything missing) ----------
var SCHEMA = {
  People: ['PersonID','Name','Active','Kind','TrackWeight','HeightIn','StartWeightLb','GoalWeightLb','CalTarget','ProteinTarget','CarbTarget','FatTarget','FiberTarget','WithingsUserID','Color','Notes','Updated'],
  Weights: ['WeightID','PersonID','Date','Time','WeightLb','BodyFatPct','MuscleLb','Source','ExternalID','Notes','Created'],
  Recipes: ['RecipeID','Name','Status','Source','SourceURL','PhotoFileID','Servings','YieldCups','PrepMin','CookMin','TotalMin','Tags','MakesLeftovers','Instructions','TotalCal','TotalProtein','TotalCarbs','TotalFat','TotalFiber','CalPerCup','ProteinPerCup','CarbsPerCup','FatPerCup','FiberPerCup','RatingKeith','RatingLA','Notes','TimesCooked','LastCooked','Created','Updated','Description'],
  Ingredients: ['IngredientID','RecipeID','Line','RawText','Qty','Unit','Label','Item','Grams','FDCID','Cal','Protein','Carbs','Fat','Fiber','Section','Staple','Optional','Updated'],
  Batches: ['BatchID','RecipeID','CookedDate','YieldCups','CupsLeft','Changes','CalPerCup','ProteinPerCup','CarbsPerCup','FatPerCup','Status','Created'],
  Foods: ['FoodID','Name','Brand','ServingDesc','ServingGrams','Cal','Protein','Carbs','Fat','Fiber','FDCID','Barcode','Favorite','UsualFor','TimesUsed','LastUsed','Created'],
  FoodLog: ['LogID','Date','Meal','PersonID','Kind','RefID','Description','Amount','Unit','Cal','Protein','Carbs','Fat','Fiber','Method','Estimated','PhotoFileID','Created'],
  MealPlan: ['PlanID','WeekStart','Date','Meal','RecipeID','IsLeftover','BatchRef','PortionsJSON','StartBy','PrepAhead','Status','Notes','Scale','Updated'],
  Days: ['Date','Eaters','Skip','Note','Updated'],
  Shopping: ['ItemID','WeekStart','Item','Qty','Unit','Section','FromRecipes','Have','Checked','HEBProduct','EstPrice','Notes','Updated'],
  HEBProducts: ['Key','ProductName','Size','Price','URL','Store','LastBought','Notes','Updated'],
  Pantry: ['Item','Staple','OnHand','Section','Updated'],
  Targets: ['TargetID','PersonID','EffectiveDate','CalTarget','ProteinTarget','CarbTarget','FatTarget','Reason','Created'],
  Settings: ['Key','Value','Notes'],
  Inbox: ['InboxID','Kind','URL','Note','FileIDs','PersonID','Status','RecipeIDs','Reply','Created','Updated'],
  Log: ['Timestamp','Level','Action','Message'],
  NutrientCache: ['Key','FDCID','Description','Cal100','Protein100','Carbs100','Fat100','Fiber100','Updated']
};
// primary key column for each tab (first column unless noted)
var KEYS = { Pantry: 'Item', Settings: 'Key', HEBProducts: 'Key', NutrientCache: 'Key', Days: 'Date' };
// tabs the app is allowed to write directly
var WRITABLE = ['People','Weights','Recipes','Ingredients','Batches','Foods','FoodLog','MealPlan','Days','Shopping','HEBProducts','Pantry','Targets','Settings','Inbox'];

// ============================================================
// HTTP entry points
// ============================================================
function doGet(e) {
  var q = (e && e.parameter) || {};
  if (q.code || q.error) return withingsCallback_(q);   // Withings sends people back here after they approve
  return json_({ ok: true, app: 'Maslife', version: SCRIPT_VERSION });
}

// The app POSTs text/plain JSON (avoids CORS preflight): {pass, action, ...}
function doPost(e) {
  var req = {};
  try { req = JSON.parse(e.postData.contents || '{}'); } catch (err) { return json_({ ok: false, error: 'Bad JSON' }); }
  var pass = PropertiesService.getScriptProperties().getProperty('APP_PASSCODE');
  if (!pass) return json_({ ok: false, error: 'APP_PASSCODE not set in Script Properties' });
  var ck = prop_('CLAUDE_KEY'), claude = !!ck && String(req.key || '') === ck;
  if (!claude && String(req.pass || '') !== pass) return json_({ ok: false, error: 'auth' });
  schemaOnce_();
  try {
    var fn = claude ? CLAUDE_ACTIONS[req.action] : ACTIONS[req.action];
    if (!fn) return json_({ ok: false, error: 'Unknown action: ' + req.action });
    var out = fn(req) || {};
    out.ok = (out.ok !== false);
    out.version = SCRIPT_VERSION; out.script = SCRIPT_VERSION;
    return json_(out);
  } catch (err) {
    log_('ERROR', req.action, String(err && err.stack || err));
    return json_({ ok: false, error: String(err.message || err) });
  }
}

var ACTIONS = {
  ping: function () { return { time: new Date().toISOString() }; },

  // For an iPhone Shortcut (Apple Health → Maslife): {person:'keith', lb:239.4, date?:'YYYY-MM-DD', time?:'07:12', source?}
  addWeight: function (req) {
    var lb = num_(req.lb || req.weight);
    if (!lb && num_(req.kg)) lb = num_(req.kg) * 2.20462;
    if (!lb) throw new Error('No weight given');
    var date = req.date || fmtDate_(new Date());
    var src = req.source || 'AppleHealth';
    var ext = src + ':' + (req.person || 'keith') + ':' + date + ':' + (req.time || '') + ':' + lb;
    var dup = readTab_('Weights').some(function (w) { return w.ExternalID === ext; });
    if (dup) return { duplicate: true };
    return withLock_(function () {
      upsertRows_('Weights', [{ WeightID: newId_('w'), PersonID: String(req.person || 'keith').toLowerCase(), Date: date,
        Time: req.time || Utilities.formatDate(new Date(), 'America/Chicago', 'HH:mm'), WeightLb: round_(lb, 1),
        BodyFatPct: req.fat || '', Source: src, ExternalID: ext }]);
      return { saved: true, lb: round_(lb, 1), date: date };
    });
  },

  // Everything the app needs on load. Optional req.tabs = ['Recipes',...]
  getAll: function (req) {
    var tabs = req.tabs || WRITABLE;
    var data = {};
    tabs.forEach(function (t) { if (SCHEMA[t]) data[t] = readTab_(t); });
    return { data: data, aiReady: !!prop_('GEMINI_KEY'), usdaReady: !!prop_('USDA_KEY'), withings: withingsStatus_() };
  },

  // Insert-or-update rows by primary key: {tab, rows:[{...}]}
  upsert: function (req) {
    assertWritable_(req.tab);
    return withLock_(function () { return { saved: upsertRows_(req.tab, req.rows || []) }; });
  },

  // Delete rows by key: {tab, ids:[...]}
  remove: function (req) {
    assertWritable_(req.tab);
    return withLock_(function () { return { removed: removeRows_(req.tab, req.ids || []) }; });
  },

  // Several writes in one round trip: {ops:[{op:'upsert'|'remove', tab, rows|ids}]}
  batch: function (req) {
    return withLock_(function () {
      var res = [];
      (req.ops || []).forEach(function (o) {
        assertWritable_(o.tab);
        res.push(o.op === 'remove' ? removeRows_(o.tab, o.ids || []) : upsertRows_(o.tab, o.rows || []));
      });
      return { results: res };
    });
  },

  // Save a full recipe with its ingredients (replaces the old ingredient rows)
  saveRecipe: function (req) {
    var r = req.recipe || {};
    if (!r.RecipeID) r.RecipeID = newId_('r');
    var now = nowIso_();
    if (!r.Created) r.Created = now;
    r.Updated = now;
    var ings = (req.ingredients || []).map(function (g, i) {
      g.RecipeID = r.RecipeID;
      if (!g.IngredientID) g.IngredientID = r.RecipeID + '-' + (i + 1);
      g.Line = i + 1; g.Updated = now; return g;
    });
    applyTotals_(r, ings);
    return withLock_(function () {
      var old = readTab_('Ingredients').filter(function (x) { return x.RecipeID === r.RecipeID; })
        .map(function (x) { return x.IngredientID; });
      removeRows_('Ingredients', old);
      upsertRows_('Ingredients', ings);
      upsertRows_('Recipes', [r]);
      return { recipe: r, ingredients: ings };
    });
  },

  // ---------------- AI: recipes ----------------
  // {text?, url?, images?:[{mime,data(base64)}]} → draft recipe + ingredients with nutrition
  parseRecipe: function (req) {
    var source = 'text', srcUrl = '', pageText = req.text || '', video = null;
    if (req.url) {
      srcUrl = req.url;
      if (/youtube\.com|youtu\.be/i.test(req.url)) { source = 'youtube'; video = req.url; }
      else {
        source = 'url';
        var page = fetchRecipePage_(req.url);
        if (page.recipe) pageText = page.recipe;   // structured recipe data found on the page
        else pageText = page.text;
      }
    }
    if (req.images && req.images.length) source = 'photo';
    if (req.describe) source = 'idea';
    var head = req.describe ? IDEA_PROMPT + '\n\nWHAT THEY WANT: ' + req.describe + familyNotes_() : RECIPE_PROMPT;
    var parts = [{ text: head + (video ? '\n\nThe recipe is in this cooking video. Watch it and write down exactly what the cook uses and does.' : '') +
      (pageText ? '\n\nRECIPE SOURCE TEXT:\n' + pageText.slice(0, 30000) : '') }];
    if (video) parts.push({ file_data: { file_uri: video } });
    (req.images || []).forEach(function (im) { parts.push({ inline_data: { mime_type: im.mime || 'image/jpeg', data: im.data } }); });
    var g = gemini_(parts, true);
    var out = draftToRecipe_(g.json || {}, source, srcUrl);
    out.model = g.model;
    return out;
  },

  // {recipe, ingredients} → a lighter version with the swaps explained
  healthier: function (req) {
    var r = req.recipe || {};
    var text = 'RECIPE: ' + r.Name + '\nMAKES: ' + (r.YieldCups ? r.YieldCups + ' cups' : (r.Servings || '?') + ' servings') +
      '\nINGREDIENTS:\n' + (req.ingredients || []).map(function (g, i) { return (i + 1) + '. ' + (g.RawText || g.Item) + (g.Grams ? ' (~' + g.Grams + ' g)' : ''); }).join('\n') +
      '\nSTEPS:\n' + (function () { try { return JSON.parse(r.Instructions || '[]').map(function (s) { return s.text || s; }).join('\n'); } catch (e) { return ''; } })();
    var g = gemini_([{ text: HEALTHIER_PROMPT + familyNotes_() + '\n\n' + text }], true);
    var out = draftToRecipe_(g.json || {}, 'healthier', r.SourceURL || '');
    out.swaps = (g.json && g.json.swaps) || [];
    out.model = g.model;
    return out;
  },

  // {likes:[names], dislikes:[names], have:[names], request?, count?} → new full recipes
  suggestRecipes: function (req) {
    var n = Math.min(4, req.count || 3);
    var ctx = 'THE FAMILY RATED THESE HIGHLY: ' + (req.likes || []).join('; ') + '\nTHEY DID NOT LIKE: ' + (req.dislikes || []).join('; ') +
      '\nALREADY IN THEIR BOOK (do not repeat): ' + (req.have || []).join('; ') + '\nIDEAS THEY TURNED DOWN BEFORE: ' + (req.declined || []).join('; ') +
      (req.request ? '\nTHIS TIME THEY ASKED FOR: ' + req.request : '') + familyNotes_();
    var g = gemini_([{ text: SUGGEST_PROMPT.replace('{N}', n) + '\n\n' + ctx }], true);
    var list = ((g.json && g.json.recipes) || []).slice(0, n).map(function (d) { var o = draftToRecipe_(d, 'idea', ''); o.why = d.why || ''; return o; });
    return { ideas: list, model: g.model };
  },

  // Recompute nutrition for edited ingredient lines: {ingredients:[...]} (uses Grams + Item)
  nutrition: function (req) {
    var ings = req.ingredients || [];
    ings.forEach(function (x) { if (!x.usdaQuery) x.usdaQuery = x.Item; });
    var miss = addNutrition_(ings, true);
    var totals = {}; applyTotals_(totals, ings);
    ings.forEach(function (x) { delete x.usdaQuery; });
    return { ingredients: ings, totals: totals, unmatched: miss };
  },

  // ---------------- AI: logging ----------------
  // {image, context?:{recipeName, calPerCup, ...}} → estimated cups / description + nutrition
  estimatePlate: function (req) {
    var ctx = req.context ? '\nKNOWN DISH: ' + JSON.stringify(req.context) : '';
    var g = gemini_([{ text: PLATE_PROMPT + ctx }, { inline_data: { mime_type: req.image.mime || 'image/jpeg', data: req.image.data } }], true);
    return finishFoodGuess_(g);
  },

  // {image} → nutrition facts from a label
  readLabel: function (req) {
    var g = gemini_([{ text: LABEL_PROMPT }, { inline_data: { mime_type: req.image.mime || 'image/jpeg', data: req.image.data } }], true);
    return { label: g.json || {}, model: g.model };
  },

  // {text:"two eggs and toast", knownFoods?:[names]} → items with nutrition
  parseFoodText: function (req) {
    var known = req.knownFoods && req.knownFoods.length ? '\nTHE FAMILY\'S SAVED FOODS (prefer these names when they match): ' + req.knownFoods.join('; ') : '';
    var g = gemini_([{ text: FOODTEXT_PROMPT + known + '\n\nWHAT THEY SAID: ' + req.text }], true);
    return finishFoodGuess_(g);
  },

  // ---------------- AI: planning ----------------
  // {recipes:[{id,name,tags,totalMin,proteinPerCup,calPerCup,lastCooked}], people:[...], nights:[...], request?}
  planWeek: function (req) {
    var g = gemini_([{ text: PLAN_PROMPT + '\n\nINPUT:\n' + JSON.stringify({
      recipes: req.recipes, people: req.people, nights: req.nights, request: req.request || '' }) }], true);
    return { plan: g.json || {}, model: g.model };
  },

  // Turn the week's ingredient lines into one merged, store-sorted list: {lines:[{item,qty,unit,recipe}], pantry:[...]}
  buildShopping: function (req) {
    var g = gemini_([{ text: SHOP_PROMPT + '\n\nINPUT:\n' + JSON.stringify({ lines: req.lines, pantryStaples: req.pantry || [] }) }], true);
    return { list: (g.json && g.json.items) || [], model: g.model };
  },

  // ---------------- Withings ----------------
  // {person} → the Withings sign-in link for that person
  withingsAuthUrl: function (req) {
    var id = prop_('WITHINGS_CLIENT_ID');
    if (!id || !prop_('WITHINGS_SECRET')) throw new Error('Add WITHINGS_CLIENT_ID and WITHINGS_SECRET in Script Properties first');
    var state = Utilities.getUuid();
    CacheService.getScriptCache().put('wstate:' + state, String(req.person || 'keith'), 900);
    var url = 'https://account.withings.com/oauth2_user/authorize2?response_type=code&client_id=' + encodeURIComponent(id) +
      '&scope=' + encodeURIComponent('user.info,user.metrics') + '&redirect_uri=' + encodeURIComponent(callbackUrl_()) +
      '&state=' + encodeURIComponent(state);
    return { url: url };
  },
  // {person?} → pulls new weigh-ins now (everyone connected if no person)
  withingsSync: function (req) {
    var res = withingsSyncAll(req.person || null);
    return { added: res.added, people: res.people, withings: withingsStatus_() };
  },
  // The app received ?code=&state= back from Withings: {code, state}
  withingsExchange: function (req) {
    var pid = CacheService.getScriptCache().get('wstate:' + req.state);
    if (!pid) throw new Error('That Withings link expired. Tap Connect again.');
    var b = wPost_('/v2/oauth2', { action: 'requesttoken', grant_type: 'authorization_code', client_id: prop_('WITHINGS_CLIENT_ID'),
      client_secret: prop_('WITHINGS_SECRET'), code: req.code, redirect_uri: callbackUrl_() });
    wSave_(pid, { access: b.access_token, refresh: b.refresh_token, expires: Date.now() + (b.expires_in - 300) * 1000, userid: b.userid, lastUpdate: 0 });
    CacheService.getScriptCache().remove('wstate:' + req.state);
    var r = withingsSyncAll(pid);
    return { person: pid, added: r.added, withings: withingsStatus_() };
  },
  withingsDisconnect: function (req) {
    PropertiesService.getScriptProperties().deleteProperty('WITHINGS_TOKENS_' + String(req.person).toLowerCase());
    return { withings: withingsStatus_() };
  },

  // ---------------- USDA ----------------
  usdaSearch: function (req) { return { results: usdaSearch_(req.query, req.branded) }; },

  // ---------------- Photos ----------------
  // {image:{mime,data}, name} → saves to Drive "Maslife Photos", returns file id
  savePhoto: function (req) {
    var folder = folder_('Maslife Photos');
    var blob = Utilities.newBlob(Utilities.base64Decode(req.image.data), req.image.mime || 'image/jpeg', req.name || ('photo-' + Date.now() + '.jpg'));
    var f = folder.createFile(blob);
    f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return { fileId: f.getId() };
  },

  // A photo or short video for the Claude inbox. Stays private in Drive: {file:{mime,data}, name?} → {fileId}
  saveInboxFile: function (req) {
    var blob = Utilities.newBlob(Utilities.base64Decode(req.file.data), req.file.mime || 'image/jpeg', req.name || ('inbox-' + Date.now()));
    return { fileId: folder_('Maslife Inbox').createFile(blob).getId() };
  }
};

// ============================================================
// Claude's scheduled inbox check. These are the ONLY things CLAUDE_KEY can do: no weights, no food log,
// no deletes, and no edits except its own unapproved drafts. Recipes it adds are always drafts until someone in the family approves them.
// ============================================================
var CLAUDE_ACTIONS = {
  // Waiting items; with nothing waiting this is all that runs
  inboxList: function () {
    return { items: readTab_('Inbox').filter(function (x) { return x.Status === 'new'; }) };
  },

  // What Claude needs to write a good recipe: tastes, targets and the recipe book. Optional {recipeIds:[...]} → full recipes
  inboxContext: function (req) {
    var want = req.recipeIds || [];
    var recipes = readTab_('Recipes');
    return {
      foodNotes: familyNotes_(),
      targets: readTab_('People').map(function (p) { return { name: p.Name, kind: p.Kind, cal: p.CalTarget, protein: p.ProteinTarget }; }),
      book: recipes.filter(function (r) { return r.Status !== 'archived'; }).map(function (r) {
        return { id: r.RecipeID, name: r.Name, tags: r.Tags, status: r.Status, ratingKeith: r.RatingKeith, ratingLA: r.RatingLA }; }),
      recipes: recipes.filter(function (r) { return want.indexOf(r.RecipeID) >= 0; }),
      ingredients: want.length ? readTab_('Ingredients').filter(function (g) { return want.indexOf(g.RecipeID) >= 0; }) : []
    };
  },

  // One uploaded photo or video: {id, fileId} → {mime, data(base64)}. Only files attached to that inbox item.
  inboxFile: function (req) {
    var b = DriveApp.getFileById(inboxFileId_(req)).getBlob();
    return { mime: b.getContentType(), data: Utilities.base64Encode(b.getBytes()) };
  },

  // Read the item's link, or watch its video: {id, fileId?}. YouTube links and videos go to Gemini, other links return the page's recipe text.
  inboxRead: function (req) {
    var it = inboxItem_(req.id);
    var ask = RECIPE_PROMPT + '\n\nThe recipe is in this cooking video. Watch it and write down exactly what the cook uses and does.';
    if (req.fileId) {
      var b = DriveApp.getFileById(inboxFileId_(req)).getBlob();
      return { draft: gemini_([{ text: ask }, { inline_data: { mime_type: b.getContentType(), data: Utilities.base64Encode(b.getBytes()) } }], true).json };
    }
    if (!/^https?:\/\//i.test(it.URL)) throw new Error('No link on this item');
    if (/^https?:\/\/([\w-]+\.)*(youtube\.com|youtu\.be)\//i.test(it.URL)) return { draft: gemini_([{ text: ask }, { file_data: { file_uri: it.URL } }], true).json };
    var page = fetchRecipePage_(it.URL);
    return { structured: !!page.recipe, text: page.recipe || page.text };
  },

  // Finish an item: {id, status:'done'|'needs_you', reply, recipes:[RECIPE_SHAPE json]}. Nutrition comes from USDA here.
  inboxDone: function (req) {
    var it = inboxItem_(req.id);
    if (it.Status !== 'new') return { already: it.Status, recipeIds: it.RecipeIDs };   // never add the same recipe twice
    var out = (req.recipes || []).slice(0, 5).map(function (d) { return draftToRecipe_(d, 'Claude inbox', it.URL || ''); });
    return withLock_(function () {
      if (inboxItem_(req.id).Status !== 'new') return { already: true };
      var recs = [], ings = [], sum = [];
      out.forEach(function (o, k) {
        var id = newId_('r') + k; o.recipe.RecipeID = id; o.recipe.Status = 'draft';
        o.ingredients.forEach(function (g, i) { g.RecipeID = id; g.IngredientID = id + '-' + (i + 1); g.Line = i + 1; ings.push(g); });
        recs.push(o.recipe);
        sum.push({ id: id, name: o.recipe.Name, cal: o.recipe.TotalCal, protein: o.recipe.TotalProtein, servings: o.recipe.Servings, cups: o.recipe.YieldCups, unmatched: o.unmatched });
      });
      upsertRows_('Ingredients', ings);
      upsertRows_('Recipes', recs);
      upsertRows_('Inbox', [{ InboxID: it.InboxID, Status: req.status === 'needs_you' ? 'needs_you' : 'done', Reply: String(req.reply || '').slice(0, 1000),
        RecipeIDs: recs.map(function (r) { return r.RecipeID; }).join(',') }]);
      return { added: sum };
    });
  },

  // Calendar for some dates plus what's needed to plan them: {from, to} (YYYY-MM-DD, up to 35 days)
  planView: function (req) {
    var st = planState_(), last = req.to || req.from, days = [];
    if (!isDate_(req.from) || !isDate_(last)) throw new Error('from and to must be YYYY-MM-DD');
    for (var d = req.from; d <= last && days.length < 35; d = addDays_(d, 1)) {
      var day = { date: d, away: st.away(d), eaters: st.eaters(d) };
      PLAN_MEALS.forEach(function (m) {
        var x = st.row(d, m), y = m === 'lunch' && !x && st.leftover(d);
        day[m] = x ? { recipe: x.RecipeID, name: st.name(x.RecipeID), status: x.Status, portions: x.PortionsJSON || '' }
          : y ? { leftovers: true, recipe: y.RecipeID, name: st.name(y.RecipeID) } : null;
        if (st.logged(d, m)) (day.logged = day.logged || []).push(m);
      });
      days.push(day);
    }
    var foods = st.foods, daily = [];
    try { daily = JSON.parse(st.setting('Daily') || '[]'); } catch (e) {}
    return {
      today: st.today, days: days, foodNotes: familyNotes_(),
      people: st.people.map(function (p) { return { id: p.PersonID, name: p.Name, kind: p.Kind, cal: p.CalTarget, protein: p.ProteinTarget }; }),
      everyDay: daily.map(function (x) {
        var f = foods.filter(function (y) { return y.FoodID === x.food; })[0];
        return f && { person: x.pid, meal: x.meal, name: f.Name, cal: round_(num_(f.Cal) * num_(x.amt), 0), protein: round_(num_(f.Protein) * num_(x.amt), 1) };
      }).filter(Boolean),
      snackFoods: foods.filter(function (f) { return num_(f.Cal) && !daily.some(function (x) { return x.food === f.FoodID; }); }).map(function (f) {
        return { id: 'food:' + f.FoodID, name: f.Name, per: f.ServingDesc || 'serving', cal: num_(f.Cal), protein: num_(f.Protein), carbs: num_(f.Carbs), fat: num_(f.Fat) };
      }),
      recipes: st.recipes.filter(function (x) { return x.Status !== 'archived'; }).map(perServing_)
    };
  },

  // Put an agreed plan on the calendar, all or nothing:
  // {meals:[{date, meal, recipe: id | newRecipes key | 'leftovers' | 'clear', portions?:{pid:n}, note?, was?}],
  //  days?:[{date, away?, eaters?}], newRecipes?:[{key, ...RECIPE_SHAPE}], check?}
  // A filled slot comes back in conflicts and nothing is saved until that meal carries was = the recipe id being replaced.
  planSend: function (req) {
    var meals = req.meals || [], days = req.days || [], fresh = req.newRecipes || [];
    if (!meals.length && !days.length) throw new Error('Nothing to send');
    if (fresh.length > 10) throw new Error('Send at most 10 new recipes at a time');
    var before = planCheck_(planState_(), meals, days, fresh), made = {};
    if (before.conflicts.length && !req.check) return { sent: false, conflicts: before.conflicts };
    fresh.forEach(function (f) { if (!before.ids[f.key]) made[f.key] = draftToRecipe_(f, 'Claude plan', f.source_url || ''); });   // USDA lookups, outside the lock
    var news = fresh.map(function (f) {
      var o = made[f.key]; if (!o) return { key: f.key, id: before.ids[f.key], alreadyInBook: true };
      var x = perServing_(o.recipe); x.key = f.key; x.unmatched = o.unmatched; delete x.id; return x;
    });
    if (req.check) return { sent: false, check: true, conflicts: before.conflicts, newRecipes: news };
    return withLock_(function () {
      var st = planState_(), now = planCheck_(st, meals, days, fresh);   // again, in case the app changed something meanwhile
      if (now.conflicts.length) return { sent: false, conflicts: now.conflicts };
      var recs = [], ings = [], rows = [], gone = [], dayRows = {}, saved = [];
      fresh.forEach(function (f, k) {
        var o = made[f.key]; if (now.ids[f.key] || !o) return;
        var id = newId_('r') + k; now.ids[f.key] = id; o.recipe.RecipeID = id; o.recipe.Status = 'active';
        o.ingredients.forEach(function (g, i) { g.RecipeID = id; g.IngredientID = id + '-' + (i + 1); g.Line = i + 1; ings.push(g); });
        recs.push(o.recipe); st.recipes.push(o.recipe);
      });
      days.forEach(function (d) {
        var x = dayRows[d.date] = { Date: d.date };
        if (d.away !== undefined) x.Skip = d.away ? 'Y' : '';
        if (d.eaters) x.Eaters = d.eaters.join(',');
      });
      meals.forEach(function (m, k) {
        var old = st.row(m.date, m.meal), id = now.ids[m.recipe] || m.recipe;
        if (st.away(m.date) && !(dayRows[m.date] && dayRows[m.date].Skip !== undefined)) (dayRows[m.date] = dayRows[m.date] || { Date: m.date }).Skip = '';
        if (id === 'clear' || id === 'leftovers') { if (old) gone.push(old.PlanID); saved.push({ date: m.date, meal: m.meal, name: id }); return; }
        var rec = st.recipe(id);
        if (rec.Status === 'draft') { rec.Status = 'active'; recs.push({ RecipeID: id, Status: 'active' }); }   // planning a draft approves it
        var row = { PlanID: old ? old.PlanID : newId_('m') + k, WeekStart: weekStart_(m.date), Date: m.date, Meal: m.meal, RecipeID: id, Status: 'planned' };
        if (m.portions) row.PortionsJSON = JSON.stringify(m.portions);
        if (m.note) row.Notes = String(m.note).slice(0, 200);
        if (!old || old.RecipeID !== id) {
          row.IsLeftover = ''; row.PrepAhead = ''; row.Scale = '';
          row.PortionsJSON = row.PortionsJSON || ''; row.Notes = row.Notes || '';
          row.StartBy = m.meal === 'dinner' ? startBy_(rec, st.setting('DinnerTime')) : '';
        }
        rows.push(row); saved.push({ date: m.date, meal: m.meal, name: rec.Name, replaced: old && old.RecipeID !== id ? st.name(old.RecipeID) : undefined });
      });
      upsertRows_('Ingredients', ings); upsertRows_('Recipes', recs);
      removeRows_('MealPlan', gone); upsertRows_('MealPlan', rows);
      upsertRows_('Days', Object.keys(dayRows).map(function (d) { return dayRows[d]; }));
      news.forEach(function (x) { x.id = now.ids[x.key]; });
      return { sent: true, saved: saved, newRecipes: news };
    });
  },

  // Correct a recipe Claude added, only while it is still an unapproved draft: {recipeId, recipe:RECIPE_SHAPE json}
  inboxRevise: function (req) {
    var mine = function () {
      var r = readTab_('Recipes').filter(function (x) { return x.RecipeID === req.recipeId; })[0];
      if (!r || r.Status !== 'draft' || r.Source !== 'Claude inbox') throw new Error('Not one of Claude\'s unapproved drafts');
      return r;
    };
    var old = mine(), o = draftToRecipe_(req.recipe || {}, 'Claude inbox', old.SourceURL);
    return withLock_(function () {
      mine();
      o.recipe.RecipeID = old.RecipeID; o.recipe.Created = old.Created;
      o.ingredients.forEach(function (g, i) { g.RecipeID = old.RecipeID; g.IngredientID = old.RecipeID + '-' + (i + 1); g.Line = i + 1; });
      removeRows_('Ingredients', readTab_('Ingredients').filter(function (g) { return g.RecipeID === old.RecipeID; }).map(function (g) { return g.IngredientID; }));
      upsertRows_('Ingredients', o.ingredients);
      upsertRows_('Recipes', [o.recipe]);
      return { revised: old.RecipeID, name: o.recipe.Name, cal: o.recipe.TotalCal, protein: o.recipe.TotalProtein, unmatched: o.unmatched };
    });
  }
};
// ---------- calendar helpers for planView / planSend (same rules as the app's plan model) ----------
var PLAN_MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
function isDate_(d) { return /^\d{4}-\d\d-\d\d$/.test(d || '') && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d; }
function addDays_(d, k) { return new Date(new Date(d + 'T12:00:00Z').getTime() + k * 864e5).toISOString().slice(0, 10); }
function weekStart_(d) { return addDays_(d, -new Date(d + 'T12:00:00Z').getUTCDay()); }
function startBy_(rec, dinner) {
  var t = String(dinner || '18:00').split(':').map(Number), m = (t[0] * 60 + t[1] - (num_(rec.TotalMin) || 45) + 1440) % 1440;
  return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + m % 60).slice(-2);
}
function perServing_(r) {
  var cups = num_(r.YieldCups) > 0, by = num_(r.Servings) || 4;
  var v = function (k) { return cups ? num_(r[k + 'PerCup']) : round_(num_(r['Total' + k]) / by, 1); };
  return { id: r.RecipeID, name: r.Name, tags: r.Tags, status: r.Status, minutes: r.TotalMin, unit: cups ? 'cup' : 'serving', makes: cups ? num_(r.YieldCups) : by,
    cal: round_(v('Cal'), 0), protein: v('Protein'), carbs: v('Carbs'), fat: v('Fat'), ratingKeith: r.RatingKeith, ratingLA: r.RatingLA, lastCooked: r.LastCooked };
}
function planState_() {
  var plan = readTab_('MealPlan'), dayRows = readTab_('Days'), sets = readTab_('Settings'), log = readTab_('FoodLog');
  var st = { today: fmtDate_(new Date()), recipes: readTab_('Recipes'), people: readTab_('People').filter(function (p) { return p.Active !== 'N'; }) };
  var day = function (d) { return dayRows.filter(function (x) { return x.Date === d; })[0] || {}; };
  st.setting = function (k) { return (sets.filter(function (x) { return x.Key === k; })[0] || {}).Value; };
  // 'food:ID' is a saved food planned as a snack; the app treats it as a one-serving recipe
  st.foods = readTab_('Foods');
  st.recipe = function (id) {
    if (/^food:/.test(id)) { var f = st.foods.filter(function (x) { return 'food:' + x.FoodID === id; })[0]; return f && { RecipeID: id, Name: f.Name, Status: 'active' }; }
    return st.recipes.filter(function (x) { return x.RecipeID === id; })[0];
  };
  st.name = function (id) { return (st.recipe(id) || {}).Name || ''; };
  // a row whose recipe was deleted shows as an empty slot in the app
  st.row = function (d, m) { return plan.filter(function (x) { return x.Date === d && x.Meal === m && x.Status !== 'removed'; })[0]; };
  st.away = function (d) { return day(d).Skip === 'Y'; };
  st.eaters = function (d) { return String(day(d).Eaters || st.setting('DefaultEaters') || st.people.map(function (p) { return p.PersonID; }).join(',')).split(','); };
  st.leftover = function (d) {
    var y = addDays_(d, -1), x = st.row(y, 'dinner');
    return st.setting('DinnerCoversLunch') !== 'N' && x && st.recipe(x.RecipeID) && !st.away(y) ? x : null;
  };
  st.logged = function (d, m) { return log.some(function (l) { return l.Date === d && l.Meal === m && l.Kind === 'recipe'; }); };
  return st;
}
// Throws on a mistake in the request; returns slots that need Keith's or Leigh Ann's yes, and ids for new recipes already in the book
function planCheck_(st, meals, days, fresh) {
  var ids = {}, keys = {}, seen = {}, dayBy = {}, conflicts = [], pids = st.people.map(function (p) { return p.PersonID; });
  var norm = function (x) { return String(x || '').trim().toLowerCase(); };
  var dateOk = function (d) { if (!isDate_(d) || d < st.today || d > addDays_(st.today, 35)) throw new Error('Date must be from today to 5 weeks out: ' + d); };
  fresh.forEach(function (f) {
    if (!f.key || !f.name || !(f.ingredients || []).length || !(f.steps || []).length || keys[f.key] || st.recipe(f.key)) throw new Error('Each new recipe needs its own key, a name, ingredients and steps: ' + (f.name || f.key));
    keys[f.key] = true;
    var same = st.recipes.filter(function (x) { return x.Status !== 'archived' && norm(x.Name) === norm(f.name); })[0];
    if (same) ids[f.key] = same.RecipeID;
  });
  days.forEach(function (d) {
    dateOk(d.date); dayBy[d.date] = d;
    if (d.eaters && (!d.eaters.length || d.eaters.some(function (p) { return pids.indexOf(p) < 0; }))) throw new Error('Unknown eater on ' + d.date);
  });
  meals.forEach(function (m) {
    var at = m.date + ' ' + m.meal, id = ids[m.recipe] || m.recipe, old = st.row(m.date, m.meal);
    dateOk(m.date);
    if (PLAN_MEALS.indexOf(m.meal) < 0) throw new Error('meal must be breakfast, lunch, dinner or snack: ' + at);
    if (seen[at]) throw new Error('Two meals for ' + at); seen[at] = m;
    if (dayBy[m.date] && dayBy[m.date].away) throw new Error(m.date + ' is marked away and has a meal');
    if (id === 'leftovers' && m.meal !== 'lunch') throw new Error('Only lunch can be leftovers: ' + at);
    if (id !== 'leftovers' && id !== 'clear' && !keys[m.recipe]) {
      var rec = st.recipe(id);
      if (/^food:/.test(id) && m.meal !== 'snack') throw new Error('Saved foods can only be planned as a snack: ' + at);
      if (!rec || rec.Status === 'archived') throw new Error('No such recipe for ' + at + ': ' + m.recipe);
    }
    Object.keys(m.portions || {}).forEach(function (p) {
      if (pids.indexOf(p) < 0 || typeof m.portions[p] !== 'number' || !(m.portions[p] >= 0 && m.portions[p] <= 10)) throw new Error('Bad portion for ' + p + ' on ' + at);
    });
    if (old && !st.recipe(old.RecipeID)) old = null;
    var add = function (why) { conflicts.push({ date: m.date, meal: m.meal, why: why, now: old ? { recipe: old.RecipeID, name: st.name(old.RecipeID), status: old.Status } : null, wanted: keys[m.recipe] && !ids[m.recipe] ? fresh.filter(function (f) { return f.key === m.recipe; })[0].name : st.name(id) || id }); };
    if (old && old.RecipeID === id) return;
    if (st.logged(m.date, m.meal)) add('logged');
    else if (st.away(m.date) && !(dayBy[m.date] && dayBy[m.date].away === false) && m.was !== 'away') add('away');
    else if (old && m.was !== old.RecipeID) add('planned');
  });
  meals.forEach(function (m) {
    if (m.recipe !== 'leftovers') return;
    var y = addDays_(m.date, -1), sent = seen[y + ' dinner'];
    if (st.setting('DinnerCoversLunch') === 'N' || !(sent ? sent.recipe !== 'clear' : st.leftover(m.date)) || dayBy[y] && dayBy[y].away) throw new Error('No dinner the night before to have leftovers from: ' + m.date);
  });
  return { ids: ids, conflicts: conflicts };
}

function inboxItem_(id) {
  var it = readTab_('Inbox').filter(function (x) { return x.InboxID === id; })[0];
  if (!it) throw new Error('No inbox item ' + id);
  return it;
}
function inboxFileId_(req) {
  if (String(inboxItem_(req.id).FileIDs || '').split(',').indexOf(String(req.fileId)) < 0) throw new Error('That file is not on this inbox item');
  return req.fileId;
}

// ============================================================
// Gemini prompts (JSON out). Gemini READS and ESTIMATES GRAMS only;
// calories/macros are computed from USDA numbers in code.
// ============================================================
var RECIPE_PROMPT = [
  'You turn recipes into structured data for a family meal-planning app. Read the photo(s) and/or text.',
  'Return ONLY JSON with this shape:',
  '{"name":str,"servings":num|null,"yield_cups":num|null,"prep_min":num|null,"cook_min":num|null,"total_min":num|null,',
  ' "tags":[str],"makes_leftovers":bool,"description":str,"notes":str,',
  ' "ingredients":[{"raw":str,"qty":str,"unit":str,"item":str,"grams":num,"usda_query":str,"section":str,"pantry_staple":bool,"optional":bool}],',
  ' "steps":[{"text":str,"timer_min":num|null}]}',
  'Rules: keep every ingredient line. "grams" = your best estimate of the grams that actually go into the dish:',
  'drained weight for drained cans (1 can black beans drained ≈ 250 g, undrained ≈ 425 g), raw weight for meat',
  '("2 lb chicken thighs" ≈ 907), 1 cup liquid ≈ 240 g unless dense. "salt to taste" ≈ 3 g.',
  '"usda_query" = a short generic name USDA FoodData Central would know (e.g. "chicken thigh raw", "black beans canned drained").',
  '"section" = one of Produce, Meat & Seafood, Dairy & Eggs, Bakery, Pantry, Canned Goods, Spices, Oils & Vinegar, Frozen, Beverages, Other.',
  '"pantry_staple" = true for salt, pepper, common dried spices, oil, cooking spray.',
  '"yield_cups": estimate total cooked volume in US cups if not stated (stews/chili/casseroles), else null.',
  'Tags from: quick (≤30 min), high protein, slow cooker, instant pot, sheet pan, one pot, grill, soup, chili, casserole, salad, breakfast, freezer friendly, kid friendly.',
  'Steps: short imperative sentences; timer_min when the step waits (simmer 20 min → 20).',
  'If part of the photo is unreadable, include what you can and say so in notes. Never invent ingredients.'
].join('\n');

// Draft JSON from Gemini → recipe + ingredient rows with USDA nutrition
function draftToRecipe_(draft, source, srcUrl) {
  var ings = (draft.ingredients || []).map(function (x, i) {
    return { IngredientID: '', Line: i + 1, RawText: x.raw || '', Qty: x.qty == null ? '' : String(x.qty), Unit: x.unit || '',
      Label: x.label || x.item || '', Item: x.item || x.label || '', Grams: num_(x.grams), Section: x.section || '',
      Staple: x.pantry_staple ? 'Y' : '', Optional: x.optional ? 'Y' : '', usdaQuery: x.usda_query || x.item || '' };
  });
  var miss = addNutrition_(ings);
  var recipe = {
    RecipeID: '', Name: draft.name || 'Untitled recipe', Status: 'draft', Source: source, SourceURL: srcUrl || '',
    Servings: num_(draft.servings) || '', YieldCups: num_(draft.yield_cups) || '', PrepMin: num_(draft.prep_min) || '',
    CookMin: num_(draft.cook_min) || '', TotalMin: num_(draft.total_min) || (num_(draft.prep_min) + num_(draft.cook_min)) || '',
    Tags: (draft.tags || []).join(', '), MakesLeftovers: draft.makes_leftovers ? 'Y' : '',
    Instructions: JSON.stringify(draft.steps || []), Notes: draft.notes || '', Description: String(draft.description || '').slice(0, 160)
  };
  applyTotals_(recipe, ings);
  ings.forEach(function (x) { delete x.usdaQuery; });
  return { recipe: recipe, ingredients: ings, unmatched: miss };
}
// Family likes/dislikes typed in the app's Settings ("FoodNotes")
function familyNotes_() {
  var n = (readTab_('Settings').filter(function (s) { return s.Key === 'FoodNotes'; })[0] || {}).Value;
  return n ? '\nFAMILY FOOD NOTES: ' + n : '';
}

var RECIPE_SHAPE = [
  '{"name":str,"servings":num|null,"yield_cups":num|null,"prep_min":num|null,"cook_min":num|null,"total_min":num|null,',
  ' "tags":[str],"makes_leftovers":bool,"description":str,"notes":str,',
  ' "ingredients":[{"raw":str,"qty":num|str,"unit":str,"label":str,"item":str,"grams":num,"usda_query":str,"section":str,"pantry_staple":bool,"optional":bool}],',
  ' "steps":[{"text":str,"timer_min":num|null}]}',
  '"description" = one appetizing sentence, under 110 characters, saying what the dish is and tastes like. No calories, no health claims.',
  'INGREDIENTS: one per line, nothing combined. "qty" is a number when possible (1.5, 0.25), "unit" a US unit (cup, tbsp, tsp, oz, lb, can, clove, whole).',
  '"label" = the short name a cook would say ("flour", "chicken thighs"). "item"/"usda_query" = a generic name USDA FoodData Central knows',
  '("chicken thigh raw", "black beans canned drained"). "grams" = grams that actually go in the pot (drained cans, raw meat; 1 cup liquid ≈ 240 g).',
  '"section" = Produce, Meat & Seafood, Dairy & Eggs, Bakery, Pantry, Canned Goods, Spices, Oils & Vinegar, Frozen, Beverages or Other.',
  '"pantry_staple" = true for salt, pepper, common dried spices, oil, cooking spray.',
  'STEPS: short imperative sentences. EVERY time a step uses an ingredient, write its number in braces, e.g. "Whisk {1}, {2} and {3}."',
  'The app replaces {1} with "flour (1 cup)", scaled to the batch, so the cook never scrolls back up. Never write "combine the dry ingredients":',
  'name each one by its token. If a step uses only part of an ingredient, write the amount yourself: "Add half of {4} (¼ cup)".',
  'Include heat level, pan size and doneness cues; "timer_min" when the step waits (simmer 20 min → 20).',
  '"yield_cups": total cooked volume in US cups for stews/chili/casseroles/bowls/pasta, else null (then give servings).',
  'Tags from: quick (≤30 min), high protein, one pot, slow cooker, instant pot, sheet pan, grill, soup, chili, casserole, salad, breakfast, snack, freezer friendly, kid friendly, meal prep.'
].join('\n');
var RECIPE_PROMPT = ['You turn recipes into structured data for a family meal-planning app. Read the photo(s), video and/or text.',
  'Return ONLY JSON with this shape:', RECIPE_SHAPE,
  'Keep the cook\'s recipe: never invent ingredients. If something is unreadable, include what you can and say so in notes.'].join('\n');
var IDEA_PROMPT = ['Write one complete, tested-style home recipe for a family meal-planning app (two adults losing weight on high protein, and one child).',
  'Return ONLY JSON with this shape:', RECIPE_SHAPE,
  'Make it genuinely tasty and practical: about 30–40 minutes on weeknights, easy cleanup, normal grocery-store (H-E-B) ingredients.'].join('\n');
var HEALTHIER_PROMPT = ['Make a lighter, higher-protein version of this family recipe that still tastes like the original.',
  'Swap in leaner proteins, more vegetables, Greek yogurt for sour cream, less oil/cheese/sugar where it barely matters, smarter starches.',
  'Keep it kid friendly and the same number of portions. Return ONLY JSON with this shape:', RECIPE_SHAPE,
  'plus "swaps":[str], each a short line like "Sour cream (1 cup) → plain Greek yogurt (1 cup): −310 cal, +20 g protein".'].join('\n');
var SUGGEST_PROMPT = ['Suggest {N} NEW dinner recipes this family would love, based on what they rate highly and what they don\'t like.',
  'Stay close to their tastes but add variety (different proteins, cuisines and cooking styles). Weeknight friendly, high protein, family friendly.',
  'Return ONLY JSON: {"recipes":[ RECIPE + "why": short reason it fits them ]} where each RECIPE has this shape:', RECIPE_SHAPE].join('\n');

var PLATE_PROMPT = [
  'Estimate what is in this bowl/plate for a food log. If a KNOWN DISH is given, it is that dish: estimate only the amount.',
  'Return ONLY JSON: {"items":[{"name":str,"amount":num,"unit":"cup"|"g"|"piece"|"oz"|"tbsp","grams":num,"usda_query":str}],',
  ' "cups_of_known_dish":num|null,"confidence":"low"|"medium"|"high","note":str}',
  'Use plate/bowl/utensil size for scale. Be honest about low confidence.'
].join('\n');

var LABEL_PROMPT = 'Read this Nutrition Facts label. Return ONLY JSON: {"name":str,"brand":str,"serving_desc":str,"serving_grams":num|null,"cal":num,"protein":num,"carbs":num,"fat":num,"fiber":num|null,"servings_per_container":num|null}. Use numbers exactly as printed; null if not visible.';

var FOODTEXT_PROMPT = [
  'Turn what the person said they ate into food-log items.',
  'Return ONLY JSON: {"items":[{"name":str,"amount":num,"unit":str,"grams":num,"usda_query":str,"meal":"breakfast"|"lunch"|"dinner"|"snack"|null,"matches_saved_food":str|null}],"note":str}',
  'Estimate grams for each item from typical portions. If they name a saved food, put its exact name in matches_saved_food.'
].join('\n');

var PLAN_PROMPT = [
  'Plan meals for a family from THEIR OWN recipe list only (use recipe ids). Each night needs a dinner; dinner leftovers cover the next day\'s lunch.',
  'If breakfast recipes are given, also pick a breakfast for each day (repeating a make-ahead breakfast is fine).',
  'Goals, in order: hit each person\'s daily protein target, keep each person near (not over) their calorie target, respect busy nights (maxMin),',
  'do not repeat a dinner within the plan, prefer highly rated and not-recently-cooked recipes, share fresh ingredients across the week. Honor the request.',
  'Return ONLY JSON: {"days":[{"date":"YYYY-MM-DD","dinner_id":str,"breakfast_id":str|null,"why":str,"prep_ahead":str|null}],"summary":str}'
].join('\n');

var SHOP_PROMPT = [
  'Merge these recipe ingredient lines into one grocery list. Combine the same item across recipes and convert to sensible',
  'buying units (e.g. "3 lb chicken thighs", "2 cans black beans", "1 bunch cilantro"). Drop anything in pantryStaples.',
  'Return ONLY JSON: {"items":[{"item":str,"qty":str,"unit":str,"section":str,"from":[recipe names]}]}',
  'Sections: Produce, Meat & Seafood, Dairy & Eggs, Bakery, Pantry, Canned Goods, Spices, Oils & Vinegar, Frozen, Beverages, Other. Sort by section in that order.'
].join('\n');

// ============================================================
// Gemini call with model fallback
// ============================================================
function gemini_(parts, wantJson) {
  var key = prop_('GEMINI_KEY');
  if (!key) throw new Error('GEMINI_KEY not set in Script Properties');
  var models = [prop_('GEMINI_MODEL') || 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
  var lastErr = '';
  for (var i = 0; i < models.length; i++) {
    var body = { contents: [{ role: 'user', parts: parts }], generationConfig: { temperature: 0.2 } };
    if (wantJson) body.generationConfig.responseMimeType = 'application/json';
    var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + models[i] + ':generateContent?key=' + key, {
      method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true });
    var code = res.getResponseCode();
    if (code !== 200) { lastErr = models[i] + ' HTTP ' + code + ': ' + res.getContentText().slice(0, 300); continue; }
    var j = JSON.parse(res.getContentText());
    var text = (((j.candidates || [])[0] || {}).content || {}).parts;
    text = (text || []).map(function (p) { return p.text || ''; }).join('');
    var out = { model: models[i], text: text };
    if (wantJson) { try { out.json = JSON.parse(stripFence_(text)); } catch (e) { lastErr = 'bad JSON from ' + models[i]; continue; } }
    return out;
  }
  log_('WARN', 'gemini', lastErr);
  throw new Error('AI unavailable: ' + lastErr);
}

function finishFoodGuess_(g) {
  var j = g.json || {};
  var items = (j.items || []).map(function (x) {
    return { name: x.name, amount: x.amount, unit: x.unit, Grams: num_(x.grams), usdaQuery: x.usda_query || x.name,
      meal: x.meal || null, matchesSavedFood: x.matches_saved_food || null, Item: x.name };
  });
  addNutrition_(items);
  items.forEach(function (x) { delete x.usdaQuery; });
  return { items: items, cupsOfKnownDish: j.cups_of_known_dish || null, confidence: j.confidence || '', note: j.note || '', model: g.model };
}

// ============================================================
// USDA nutrition (per 100 g, cached in the NutrientCache tab)
// ============================================================
var NUTR = { cal: [1008, 2047, 2048], protein: [1003], carbs: [1005], fat: [1004], fiber: [1079] };

function usdaSearch_(query, branded) {
  var key = prop_('USDA_KEY');
  if (!key) throw new Error('USDA_KEY not set in Script Properties');
  var body = { query: query, pageSize: 5, dataType: branded ? ['Branded'] : ['Foundation', 'SR Legacy'] };
  var res = UrlFetchApp.fetch('https://api.nal.usda.gov/fdc/v1/foods/search?api_key=' + key, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('USDA HTTP ' + res.getResponseCode());
  var foods = JSON.parse(res.getContentText()).foods || [];
  return foods.map(usdaShape_);
}
function usdaShape_(f) {
  {
    var get = function (ids) {
      for (var i = 0; i < ids.length; i++) {
        var n = (f.foodNutrients || []).filter(function (x) { return x.nutrientId === ids[i]; })[0];
        if (n && n.value != null) return n.value;
      }
      return 0;
    };
    return { fdcId: f.fdcId, description: f.description, cal100: get(NUTR.cal), protein100: get(NUTR.protein),
      carbs100: get(NUTR.carbs), fat100: get(NUTR.fat), fiber100: get(NUTR.fiber) };
  }
}

// Items with no meaningful calories: never sent to USDA
var ZERO_CAL = /^(salt|kosher salt|sea salt|table salt|water|ice|ice cubes|baking soda|cooking spray|black pepper|pepper|salt and pepper)$/;

// Fills Cal/Protein/Carbs/Fat/Fiber (+FDCID) on each item from Grams + usdaQuery. Returns unmatched names.
// All uncached lookups go out to USDA at the same time (fetchAll).
function addNutrition_(items, force) {
  var unmatched = [];
  var hasKey = !!prop_('USDA_KEY');
  var cache = {};
  readTab_('NutrientCache').forEach(function (c) { cache[c.Key] = c; });
  var need = {};
  items.forEach(function (x) {
    x._q = String(x.usdaQuery || x.Item || x.name || '').toLowerCase().replace(/\s+/g, ' ').trim();
    var base = String(x.Item || x.name || '').toLowerCase().trim();
    x._zero = ZERO_CAL.test(x._q) || ZERO_CAL.test(base);
    if (x._zero || !x._q) return;
    var hit = cache[x._q];
    if (!hit || (force && x.FDCID && String(hit.FDCID) !== String(x.FDCID))) need[x._q] = 1;
  });
  var queries = Object.keys(need);
  if (queries.length && hasKey) {
    var key = prop_('USDA_KEY');
    var ask = function (qs, types) {
      return UrlFetchApp.fetchAll(qs.map(function (q) {
        return { url: 'https://api.nal.usda.gov/fdc/v1/foods/search?api_key=' + key, method: 'post',
          contentType: 'application/json', muteHttpExceptions: true,
          payload: JSON.stringify({ query: q, pageSize: 8, dataType: types }) };
      })).map(function (res, i) {
        if (res.getResponseCode() !== 200) { log_('WARN', 'usda', qs[i] + ' HTTP ' + res.getResponseCode()); return null; }
        return pickFood_(qs[i], JSON.parse(res.getContentText()).foods || []);
      });
    };
    var best = {};
    ask(queries, ['Foundation', 'SR Legacy']).forEach(function (f, i) { best[queries[i]] = f; });
    // No match, or one that misses a key word ("rice paper" → plain rice)? Try the survey foods and keep the closer one.
    var weak = queries.filter(function (q) { return matchScore_(q, best[q]) < keyWords_(q).length; });
    if (weak.length) ask(weak, ['Survey (FNDDS)']).forEach(function (f, i) {
      if (f && f.cal100 && matchScore_(weak[i], f) > matchScore_(weak[i], best[weak[i]])) best[weak[i]] = f;
    });
    var newRows = [];
    queries.forEach(function (q) {
      var f = best[q]; if (!f) return;
      var row = { Key: q, FDCID: f.fdcId, Description: f.description, Cal100: f.cal100, Protein100: f.protein100,
        Carbs100: f.carbs100, Fat100: f.fat100, Fiber100: f.fiber100, Updated: nowIso_() };
      cache[q] = row; newRows.push(row);
    });
    if (newRows.length) {   // saving the cache is optional: if the Sheet is busy, skip it rather than fail the lookup
      var lk = LockService.getScriptLock();
      if (lk.tryLock(3000)) { try { upsertRows_('NutrientCache', newRows); } finally { lk.releaseLock(); } }
    }
  }
  items.forEach(function (x) {
    var grams = num_(x.Grams);
    if (x._zero) { x.FDCID = ''; x.Cal = 0; x.Protein = 0; x.Carbs = 0; x.Fat = 0; x.Fiber = 0; }
    else {
      var hit = cache[x._q];
      if (!hit || !grams) { unmatched.push(x.Item || x.name || x._q); }
      else {
        var k = grams / 100;
        x.FDCID = hit.FDCID;
        x.Cal = round_(hit.Cal100 * k, 0);
        x.Protein = round_(hit.Protein100 * k, 1);
        x.Carbs = round_(hit.Carbs100 * k, 1);
        x.Fat = round_(hit.Fat100 * k, 1);
        x.Fiber = round_(hit.Fiber100 * k, 1);
      }
    }
    delete x._q; delete x._zero;
  });
  return unmatched;
}

// Best USDA result: must share a key word with the query (so "salt" can't become "salt pork")
function keyWords_(q) { return q.split(' ').filter(function (w) { return w.length > 2 && ['raw','cooked','canned','fresh','drained','diced','chopped'].indexOf(w) < 0; }); }
function matchScore_(q, f) { if (!f) return 0; var d = f.description.toLowerCase(); return keyWords_(q).filter(function (w) { return d.indexOf(w) >= 0; }).length; }
function pickFood_(q, foods) {
  var words = keyWords_(q);
  var mapped = foods.map(function (f) { return usdaShape_(f); });
  var scored = mapped.map(function (f) {
    var d = f.description.toLowerCase();
    var s = 0; words.forEach(function (w) { if (d.indexOf(w) >= 0) s++; });
    if (d.indexOf(words[0] || '') === 0) s += 0.5;   // description starts with the main word
    return { f: f, s: s };
  }).filter(function (o) { return o.s >= 1; });
  scored.sort(function (a, b) { return b.s - a.s; });
  return scored.length ? scored[0].f : null;
}

// Totals for the pot + per-cup numbers
function applyTotals_(r, ings) {
  var t = { Cal: 0, Protein: 0, Carbs: 0, Fat: 0, Fiber: 0 };
  ings.forEach(function (x) {
    if (x.Optional === 'Y') return;
    Object.keys(t).forEach(function (k) { t[k] += num_(x[k]); });
  });
  r.TotalCal = round_(t.Cal, 0); r.TotalProtein = round_(t.Protein, 1); r.TotalCarbs = round_(t.Carbs, 1);
  r.TotalFat = round_(t.Fat, 1); r.TotalFiber = round_(t.Fiber, 1);
  var cups = num_(r.YieldCups);
  if (cups > 0) {
    r.CalPerCup = round_(t.Cal / cups, 0); r.ProteinPerCup = round_(t.Protein / cups, 1);
    r.CarbsPerCup = round_(t.Carbs / cups, 1); r.FatPerCup = round_(t.Fat / cups, 1); r.FiberPerCup = round_(t.Fiber / cups, 1);
  } else {
    r.CalPerCup = r.ProteinPerCup = r.CarbsPerCup = r.FatPerCup = r.FiberPerCup = '';
  }
  return r;
}

// ============================================================
// Recipe web pages: use the page's own structured recipe data when it has it
// ============================================================
function fetchRecipePage_(url) {
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true,
    headers: { 'User-Agent': 'Mozilla/5.0 (Maslife recipe import)' } });
  if (res.getResponseCode() >= 400) throw new Error('Could not open that page (HTTP ' + res.getResponseCode() + ')');
  var html = res.getContentText();
  var blocks = html.match(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (var i = 0; i < blocks.length; i++) {
    try {
      var j = JSON.parse(blocks[i].replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, ''));
      var rec = findRecipe_(j);
      if (rec) return { recipe: JSON.stringify(rec).slice(0, 30000) };
    } catch (e) {}
  }
  var text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  return { text: text.slice(0, 30000) };
}
function findRecipe_(j) {
  if (!j) return null;
  if (Array.isArray(j)) { for (var i = 0; i < j.length; i++) { var r = findRecipe_(j[i]); if (r) return r; } return null; }
  var t = j['@type']; if (t === 'Recipe' || (Array.isArray(t) && t.indexOf('Recipe') >= 0)) return j;
  if (j['@graph']) return findRecipe_(j['@graph']);
  return null;
}

// ============================================================
// Sheet helpers
// ============================================================
function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function sheet_(tab) {
  var sh = ss_().getSheetByName(tab);
  if (!sh) { ensureSchema(); sh = ss_().getSheetByName(tab); }
  return sh;
}
function keyCol_(tab) { return KEYS[tab] || SCHEMA[tab][0]; }

function readTab_(tab) {
  var sh = sheet_(tab);
  var v = sh.getDataRange().getValues();
  if (v.length < 2) return [];
  var h = v[0];
  return v.slice(1).filter(function (r) { return r.join('') !== ''; }).map(function (r) {
    var o = {};
    h.forEach(function (k, i) { o[k] = r[i] instanceof Date ? fmtCell_(r[i]) : r[i]; });
    return o;
  });
}

function upsertRows_(tab, rows) {
  if (!rows.length) return 0;
  var sh = sheet_(tab);
  var v = sh.getDataRange().getValues();
  var h = v[0];
  var kc = h.indexOf(keyCol_(tab));
  var index = {};
  for (var i = 1; i < v.length; i++) index[String(v[i][kc])] = i;
  var appended = [], lo = Infinity, hi = -1;
  rows.forEach(function (o) {
    if (o[keyCol_(tab)] === undefined || o[keyCol_(tab)] === '') o[keyCol_(tab)] = newId_(tab.charAt(0).toLowerCase());
    if (h.indexOf('Updated') >= 0) o.Updated = nowIso_();
    if (h.indexOf('Created') >= 0 && !o.Created) o.Created = nowIso_();
    var at = index[String(o[keyCol_(tab)])];
    if (at !== undefined) {
      var row = at < v.length ? v[at] : appended[at - v.length];
      h.forEach(function (k, c) { if (o[k] !== undefined) row[c] = o[k]; });
      if (at < v.length) { lo = Math.min(lo, at); hi = Math.max(hi, at); }
    } else {
      index[String(o[keyCol_(tab)])] = v.length + appended.length;
      appended.push(h.map(function (k) { return o[k] !== undefined ? o[k] : ''; }));
    }
  });
  var txt = function (row) { return row.map(function (x) { return x === null || x === undefined ? '' : (x instanceof Date ? fmtCell_(x) : String(x)); }); };
  if (hi >= 0) sh.getRange(lo + 1, 1, hi - lo + 1, h.length).setNumberFormat('@').setValues(v.slice(lo, hi + 1).map(txt));
  if (appended.length) sh.getRange(sh.getLastRow() + 1, 1, appended.length, h.length).setNumberFormat('@').setValues(appended.map(txt));
  return rows.length;
}

function removeRows_(tab, ids) {
  if (!ids.length) return 0;
  var sh = sheet_(tab);
  var v = sh.getDataRange().getValues();
  var kc = v[0].indexOf(keyCol_(tab));
  var set = {}; ids.forEach(function (x) { set[String(x)] = 1; });
  var n = 0;
  for (var i = v.length - 1; i >= 1; i--) {
    if (!set[String(v[i][kc])]) continue;
    var end = i; while (i > 1 && set[String(v[i - 1][kc])]) i--;
    if (end - i + 1 >= sh.getMaxRows() - 1) sh.insertRowAfter(sh.getMaxRows());   // Sheets won't delete every unfrozen row
    sh.deleteRows(i + 1, end - i + 1); n += end - i + 1;
  }
  return n;
}

// After a new version is deployed, the first request adds any missing tabs or columns
function schemaOnce_() {
  if (prop_('SCHEMA_FOR') === SCRIPT_VERSION) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;   // the next request tries again
  try {
    if (prop_('SCHEMA_FOR') !== SCRIPT_VERSION) { ensureSchema(); PropertiesService.getScriptProperties().setProperty('SCHEMA_FOR', SCRIPT_VERSION); }
  } catch (e) { log_('ERROR', 'schema', String(e)); } finally { lock.releaseLock(); }
}

// Creates any missing tab or column (safe to run any time)
function ensureSchema() {
  var ss = ss_();
  Object.keys(SCHEMA).forEach(function (tab) {
    var sh = ss.getSheetByName(tab);
    if (!sh) { sh = ss.insertSheet(tab); sh.appendRow(SCHEMA[tab]); sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, SCHEMA[tab].length).setFontWeight('bold').setFontColor('#ffffff').setBackground('#1F6F4A'); return; }
    var h = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0];
    SCHEMA[tab].forEach(function (col) {
      if (h.indexOf(col) < 0) { sh.getRange(1, sh.getLastColumn() + 1).setValue(col).setFontWeight('bold'); h.push(col); }
    });
  });
  // Plain text everywhere below the header, so Sheets never converts values (the app parses numbers itself)
  Object.keys(SCHEMA).forEach(function (tab) {
    var sh = ss.getSheetByName(tab);
    sh.getRange(2, 1, Math.max(1, sh.getMaxRows() - 1), sh.getMaxColumns()).setNumberFormat('@');
  });
  var nc = ss.getSheetByName('NutrientCache'); if (nc) nc.hideSheet();
}

// ============================================================
// Withings (OAuth 2, Public API). Tokens live in Script Properties, one per person.
// ============================================================
var WITHINGS_API = 'https://wbsapi.withings.net';
var APP_URL = 'https://kmaslin.github.io/Maslife/';
function callbackUrl_() { return APP_URL; }
function wTokens_(pid) { try { return JSON.parse(prop_('WITHINGS_TOKENS_' + pid) || 'null'); } catch (e) { return null; } }
function wSave_(pid, t) { PropertiesService.getScriptProperties().setProperty('WITHINGS_TOKENS_' + pid, JSON.stringify(t)); }

function withingsStatus_() {
  var out = { configured: !!(prop_('WITHINGS_CLIENT_ID') && prop_('WITHINGS_SECRET')), people: {} };
  var all = PropertiesService.getScriptProperties().getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('WITHINGS_TOKENS_') !== 0) return;
    var t = {}; try { t = JSON.parse(all[k]); } catch (e) {}
    out.people[k.slice(16)] = { connected: true, lastSync: t.lastSync || '', lastError: t.lastError || '' };
  });
  return out;
}

function wPost_(path, params, token) {
  var opt = { method: 'post', payload: params, muteHttpExceptions: true };
  if (token) opt.headers = { Authorization: 'Bearer ' + token };
  var res = UrlFetchApp.fetch(WITHINGS_API + path, opt);
  var j = {}; try { j = JSON.parse(res.getContentText()); } catch (e) { throw new Error('Withings HTTP ' + res.getResponseCode()); }
  if (j.status !== 0) throw new Error('Withings error ' + j.status + (j.error ? ': ' + j.error : ''));
  return j.body;
}

function withingsCallback_(q) {
  var page = function (title, msg) {
    return HtmlService.createHtmlOutput('<meta name="viewport" content="width=device-width,initial-scale=1"><div style="font:17px system-ui;max-width:420px;margin:60px auto;padding:0 20px;text-align:center;color:#122120"><h2>' + title + '</h2><p>' + msg + '</p><p><a style="display:inline-block;background:#0a8a74;color:#fff;padding:12px 22px;border-radius:12px;text-decoration:none" href="https://kmaslin.github.io/Maslife/">Back to Maslife</a></p></div>').setTitle('Maslife · Withings');
  };
  if (q.error) return page('Not connected', 'Withings said: ' + q.error);
  var pid = CacheService.getScriptCache().get('wstate:' + q.state);
  if (!pid) return page('Link expired', 'Please start again from Settings in Maslife.');
  try {
    var b = wPost_('/v2/oauth2', { action: 'requesttoken', grant_type: 'authorization_code', client_id: prop_('WITHINGS_CLIENT_ID'),
      client_secret: prop_('WITHINGS_SECRET'), code: q.code, redirect_uri: callbackUrl_() });
    wSave_(pid, { access: b.access_token, refresh: b.refresh_token, expires: Date.now() + (b.expires_in - 300) * 1000, userid: b.userid, lastUpdate: 0 });
    CacheService.getScriptCache().remove('wstate:' + q.state);
    var r = withingsSyncAll(pid);
    return page('Withings connected ✓', 'Brought in ' + r.added + ' weigh-in' + (r.added === 1 ? '' : 's') + '. New ones will sync every hour.');
  } catch (e) {
    log_('ERROR', 'withings', String(e));
    return page('Something went wrong', String(e.message || e));
  }
}

function wAccess_(pid) {
  var t = wTokens_(pid);
  if (!t) return null;
  if (Date.now() < t.expires) return t;
  var b = wPost_('/v2/oauth2', { action: 'requesttoken', grant_type: 'refresh_token', client_id: prop_('WITHINGS_CLIENT_ID'),
    client_secret: prop_('WITHINGS_SECRET'), refresh_token: t.refresh });
  t.access = b.access_token; t.refresh = b.refresh_token;           // refresh token rotates: always keep the new one
  t.expires = Date.now() + (b.expires_in - 300) * 1000;
  wSave_(pid, t);
  return t;
}

// Hourly trigger (and "Sync now"). Returns {added, people}
function withingsSyncAll(onlyPid) {
  var st = withingsStatus_(), added = 0, done = [];
  if (typeof onlyPid !== 'string') onlyPid = null;   // the hourly trigger passes an event object
  var pids = Object.keys(st.people).filter(function (p) { return !onlyPid || p === onlyPid; });
  if (!pids.length) return { added: 0, people: [] };
  var have = {};
  readTab_('Weights').forEach(function (w) { if (w.ExternalID) have[w.ExternalID] = 1; });
  pids.forEach(function (pid) {
    var t;
    try {
      t = wAccess_(pid); if (!t) return;
      var rows = [], params = { action: 'getmeas', meastypes: '1,6,76', category: 1 };
      if (t.lastUpdate) params.lastupdate = t.lastUpdate;
      else { params.startdate = Math.floor(Date.now() / 1000) - 365 * 86400; params.enddate = Math.floor(Date.now() / 1000); }
      var more = true, offset = 0, updatetime = t.lastUpdate, guard = 0;
      while (more && guard++ < 20) {
        if (offset) params.offset = offset;
        var b = wPost_('/measure', params, t.access);
        updatetime = b.updatetime || updatetime;
        (b.measuregrps || []).forEach(function (g) {
          var ext = 'withings:' + g.grpid;
          if (have[ext]) return;
          var v = {};
          (g.measures || []).forEach(function (m) { v[m.type] = m.value * Math.pow(10, m.unit); });
          if (!v[1]) return;   // weight is required
          var d = new Date(g.date * 1000);
          rows.push({ WeightID: newId_('w'), PersonID: pid, Date: fmtDate_(d), Time: Utilities.formatDate(d, 'America/Chicago', 'HH:mm'),
            WeightLb: round_(v[1] * 2.20462, 1), BodyFatPct: v[6] ? round_(v[6], 1) : '', MuscleLb: v[76] ? round_(v[76] * 2.20462, 1) : '',
            Source: 'Withings', ExternalID: ext });
          have[ext] = 1;
        });
        more = b.more === 1 || b.more === true; offset = b.offset || 0;
      }
      if (rows.length) withLock_(function () { upsertRows_('Weights', rows); });
      added += rows.length; done.push(pid);
      t = wTokens_(pid); t.lastUpdate = updatetime || Math.floor(Date.now() / 1000); t.lastSync = nowIso_(); t.lastError = ''; wSave_(pid, t);
    } catch (e) {
      log_('ERROR', 'withings:' + pid, String(e));
      var tt = wTokens_(pid); if (tt) { tt.lastError = String(e.message || e).slice(0, 200); tt.lastSync = nowIso_(); wSave_(pid, tt); }
    }
  });
  return { added: added, people: done };
}
function testWithings() {
  Logger.log('Callback URL to paste into the Withings developer dashboard: ' + callbackUrl_());
  Logger.log('Status: ' + JSON.stringify(withingsStatus_()));
  if (Object.keys(withingsStatus_().people).length) Logger.log('Sync: ' + JSON.stringify(withingsSyncAll()));
}

// ============================================================
// Backups (run setupTriggers once)
// ============================================================
function setupTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['weeklyBackup', 'withingsSyncAll'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('weeklyBackup').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(3).create();
  ScriptApp.newTrigger('withingsSyncAll').timeBased().everyHours(1).create();
  ensureSchema();
  Logger.log('Weekly backup (Sundays ~3 AM) and hourly Withings sync scheduled; schema checked.');
  Logger.log('Withings callback URL: ' + callbackUrl_());
  if (!prop_('CLAUDE_KEY')) PropertiesService.getScriptProperties().setProperty('CLAUDE_KEY', 'mk_' + (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  Logger.log('CLAUDE_KEY is ready in Project Settings → Script Properties. Copy it from there; do not paste it into a chat.');
}
function weeklyBackup() {
  var folder = folder_('Maslife Backups');
  DriveApp.getFileById(ss_().getId()).makeCopy('Maslife Backend — backup ' + fmtDate_(new Date()), folder);
  var files = [], it = folder.getFiles();
  while (it.hasNext()) files.push(it.next());
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(12).forEach(function (f) { f.setTrashed(true); });   // keep ~3 months
  log_('INFO', 'backup', 'Weekly backup saved');
}

// ============================================================
// Tests — run from the editor and read the Execution log
// ============================================================
function testSetup() {
  Logger.log('Script ' + SCRIPT_VERSION);
  Logger.log('APP_PASSCODE set: ' + !!prop_('APP_PASSCODE'));
  Logger.log('GEMINI_KEY set: ' + !!prop_('GEMINI_KEY'));
  Logger.log('USDA_KEY set: ' + !!prop_('USDA_KEY'));
  ensureSchema();
  Logger.log('Tabs OK: ' + Object.keys(SCHEMA).join(', '));
}
function testRecipe() {
  var t0 = Date.now();
  var out = ACTIONS.parseRecipe({ text: 'Turkey chili. 2 lb lean ground turkey, 1 onion diced, 2 cans black beans drained, 1 can diced tomatoes, 2 tbsp chili powder, 1 tsp cumin, salt. Brown turkey and onion 8 min, add the rest, simmer 25 min. Makes about 10 cups.' });
  Logger.log('model: ' + out.model);
  Logger.log('recipe: ' + out.recipe.Name + ' | ' + out.recipe.YieldCups + ' cups | ' + out.recipe.CalPerCup + ' cal/cup | ' + out.recipe.ProteinPerCup + ' g protein/cup');
  out.ingredients.forEach(function (x) { Logger.log('  ' + x.RawText + ' → ' + x.Grams + ' g, ' + x.Cal + ' cal, ' + x.Protein + ' g P'); });
  Logger.log('unmatched: ' + JSON.stringify(out.unmatched) + ' | took ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
}

// ============================================================
// small utilities
// ============================================================
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function assertWritable_(tab) { if (WRITABLE.indexOf(tab) < 0) throw new Error('Tab not writable: ' + tab); }
function withLock_(fn) { var l = LockService.getScriptLock(); l.waitLock(60000); try { return fn(); } finally { l.releaseLock(); } }
function newId_(p) { return p + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36); }
function nowIso_() { return Utilities.formatDate(new Date(), 'America/Chicago', "yyyy-MM-dd'T'HH:mm:ss"); }
// A date cell from before v3's plain-text format: time-only, date-only or date+time
function fmtCell_(d) {
  if (d.getFullYear() < 1901) return Utilities.formatDate(d, 'America/Chicago', 'HH:mm');
  var t = Utilities.formatDate(d, 'America/Chicago', 'HH:mm:ss');
  return t === '00:00:00' ? fmtDate_(d) : Utilities.formatDate(d, 'America/Chicago', "yyyy-MM-dd'T'HH:mm:ss");
}
function fmtDate_(d) { return Utilities.formatDate(d, 'America/Chicago', 'yyyy-MM-dd'); }
function num_(x) { var n = parseFloat(x); return isNaN(n) ? 0 : n; }
function round_(x, d) { var m = Math.pow(10, d); return Math.round(num_(x) * m) / m; }
function stripFence_(t) { return String(t).replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim(); }
function folder_(name) { var it = DriveApp.getFoldersByName(name); return it.hasNext() ? it.next() : DriveApp.createFolder(name); }
function log_(level, action, msg) {
  try { ss_().getSheetByName('Log').appendRow([nowIso_(), level, action, String(msg).slice(0, 2000)]); } catch (e) {}
}
