# Out of Milk, Skimmed

A userscript that adds search to the Out of Milk web app at [outofmilk.com](https://web.outofmilk.com/). Search all your lists at once, move items between lists, and find and remove duplicates.

**[Install from Greasy Fork](https://greasyfork.org/scripts/613164-out-of-milk-skimmed-search-move-dedupe-your-lists)**

![Find duplicates showing two copies of coffee beans and three of milk, spread over several lists](screenshots/find-duplicates.png)

## Search all your Out of Milk lists

A search box above your lists shows matches from every list, without leaving the page. Items you've checked off are crossed out, and **Go to List** opens the list an item is on.

![Searching for milk across all Out of Milk lists](screenshots/search-results.png)

## Move items between lists

Click **Move** on a search result and pick another shopping list. If that list already has the item, you're told before you move it. The result stays put and shows its new list.

**Delete** is there too. You see exactly what will go, and confirm it first.

Move, Go to List and Delete are also added to the site's own List Search page, with a link to Find duplicates.

## Remove duplicates from Out of Milk

**Find duplicates** shows every name that's on your shopping lists more than once, with the date each copy was added. Capital letters don't matter.

- **Keep this** keeps one copy and deletes the others, after showing you which is which.
- Once a name is down to one copy, **Hide uniques** gets it out of the way.

![The Keep this box, listing the copy to keep and the two to delete](screenshots/keep-this.png)

## Install

1. Install a userscript manager, such as [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
   - New to userscripts? In Chrome, Edge and other Chromium browsers, go to `chrome://extensions`, click **Details** on your userscript manager and turn on **Allow User Scripts**. Without it, no scripts run. (In older versions, turn on **Developer mode** on that page instead.)
2. Install it from [Greasy Fork](https://greasyfork.org/scripts/613164-out-of-milk-skimmed-search-move-dedupe-your-lists). Or open [`out-of-milk-skimmed.user.js`](out-of-milk-skimmed.user.js) here and choose **Raw**, and your userscript manager will offer to install it.
3. Open [your shopping lists](https://web.outofmilk.com/shoppinglist.aspx).

Tested with Tampermonkey in Chrome.

## Good to know

- **There is no undo.** A deleted item is gone, so read the box before you confirm.
- Move, Delete and Find duplicates work on **shopping lists** only. Pantry and to-do items show up in searches, with Go to List.
- If the site doesn't confirm a move or delete, the script reads your lists again to check, and tells you if it still can't be sure. It never sends the request twice.
- If two copies can't be told apart, it stops and says so instead of guessing.

## Privacy and what it touches

- It runs only on Out of Milk's list and List Search pages, and asks for no special permissions (`@grant none`).
- It only talks to `web.outofmilk.com`, using your own signed-in session. Nothing is sent anywhere else.
- A search reads the shopping lists in its results, to see what's checked off. Find duplicates reads all your shopping lists.
- It stores nothing.

This is an unofficial script. It isn't made by or affiliated with Out of Milk.

## Licence

[GPL-3.0-or-later](LICENSE)
