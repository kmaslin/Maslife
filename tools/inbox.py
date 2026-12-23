#!/usr/bin/env python3
"""Claude's scheduled inbox check for Maslife. Needs MASLIFE_CLAUDE_KEY in the environment (never commit it).

  inbox.py list                     waiting items (JSON)
  inbox.py context [recipeId ...]   tastes, targets, recipe book; full recipes for the ids given
  inbox.py file ITEM FILE OUT       save an uploaded photo/video to OUT
  inbox.py read ITEM [FILE]         recipe text from the item's link, or Gemini's draft of a YouTube link / uploaded video
  inbox.py done ITEM result.json    {"status":"done"|"needs_you","reply":"...","recipes":[...]}  (saved as drafts)
  inbox.py revise RECIPE recipe.json   correct one of our own drafts before it is approved (one recipe object)

Calendar (see PLAN.md):
  inbox.py plan FROM TO             what's planned on those dates, plus people, targets, snacks and recipes with nutrition
  inbox.py check plan.json          test a plan without saving: conflicts, and real nutrition for new recipes
  inbox.py send plan.json           put it on the calendar; saves nothing if it returns conflicts
"""
import base64, json, os, sys, urllib.error, urllib.request
API = 'https://script.google.com/macros/s/AKfycbypkjOMTrhJ_Ut1HIh4CMJuH4VRZvBEFd9RnU4xthVjPKGxLP8P25vu-MrhcdvkYRDpyQ/exec'

def call(action, **body):
    key = os.environ.get('MASLIFE_CLAUDE_KEY')
    if not key: sys.exit('NOT_SET_UP: MASLIFE_CLAUDE_KEY is missing from this environment')
    req = urllib.request.Request(os.environ.get('MASLIFE_API', API), json.dumps({'key': key, 'action': action, **body}).encode(), {'Content-Type': 'text/plain;charset=utf-8'})
    try: raw = urllib.request.urlopen(req, timeout=300).read()
    except (urllib.error.URLError, TimeoutError) as e: sys.exit(f'UNREACHABLE: {e}')
    try: d = json.loads(raw)
    except ValueError: sys.exit('BAD_ANSWER: the backend did not return data')
    if not d.get('ok'):
        sys.exit('NOT_SET_UP: the backend does not accept this key (backend older than v7, or a different CLAUDE_KEY)' if d.get('error') == 'auth' else 'ERROR: ' + str(d.get('error')))
    return d

def main(a):
    if a[:1] == ['list']: out = call('inboxList')['items']
    elif a[:1] == ['context']: out = call('inboxContext', recipeIds=a[1:])
    elif a[:1] == ['file'] and len(a) == 4:
        d = call('inboxFile', id=a[1], fileId=a[2]); open(a[3], 'wb').write(base64.b64decode(d['data'])); out = {'saved': a[3], 'mime': d['mime']}
    elif a[:1] == ['read'] and len(a) in (2, 3): out = call('inboxRead', id=a[1], **({'fileId': a[2]} if len(a) == 3 else {}))
    elif a[:1] == ['done'] and len(a) == 3: out = call('inboxDone', id=a[1], **json.load(open(a[2])))
    elif a[:1] == ['revise'] and len(a) == 3: out = call('inboxRevise', recipeId=a[1], recipe=json.load(open(a[2])))
    elif a[:1] == ['plan'] and len(a) == 3: out = call('planView', **{'from': a[1], 'to': a[2]})
    elif a[:1] in (['check'], ['send']) and len(a) == 2: out = call('planSend', **{**json.load(open(a[1])), 'check': a[0] == 'check'})
    else: sys.exit(__doc__)
    print(json.dumps(out, indent=1, ensure_ascii=False))
main(sys.argv[1:])
