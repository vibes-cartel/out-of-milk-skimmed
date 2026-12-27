// ==UserScript==
// @name         Out of Milk, Skimmed: Search, Move & Dedupe Your Lists
// @namespace    https://github.com/vibes-cartel
// @version      1.0.0
// @description  Search all your Out of Milk lists from any list page, move or delete what you find, and clear out duplicates.
// @author       vibes-cartel
// @license      GPL-3.0-or-later
// @homepageURL  https://github.com/vibes-cartel/out-of-milk-skimmed
// @supportURL   https://github.com/vibes-cartel/out-of-milk-skimmed/issues
// @downloadURL  https://raw.githubusercontent.com/vibes-cartel/out-of-milk-skimmed/main/out-of-milk-skimmed.user.js
// @updateURL    https://raw.githubusercontent.com/vibes-cartel/out-of-milk-skimmed/main/out-of-milk-skimmed.user.js
// @icon         https://static.outofmilk.com/static/favicon.ico
// @icon64       https://outofmilk.com/wp-content/uploads/cropped-Frame-1000004161-3-192x192.png
// @match        https://web.outofmilk.com/shoppinglist.aspx*
// @match        https://web.outofmilk.com/ShoppingList.aspx*
// @match        https://web.outofmilk.com/todolist.aspx*
// @match        https://web.outofmilk.com/Todolist.aspx*
// @match        https://web.outofmilk.com/Pantry.aspx*
// @match        https://web.outofmilk.com/pantry.aspx*
// @match        https://web.outofmilk.com/ListSearch.aspx*
// @match        https://web.outofmilk.com/listsearch.aspx*
// @grant        none
// ==/UserScript==

/*
 * Adds a search box above your lists, with Move, Go to List and Delete on
 * each shopping-list result, and the same buttons on the site's own List
 * Search page. Find duplicates shows every name that is on your shopping
 * lists more than once.
 *
 * It only talks to web.outofmilk.com, using the requests the site itself
 * uses. Every move and delete looks the item up fresh, asks first, sends
 * one request, and is never retried. There is no undo.
 */

(function () {
    'use strict';

    // ---------- shared helpers ----------

    // Accepts anything, including numbers and null.
    function escapeHtml(s) {
        return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    // Turn a raw Created stamp ("2026-12-12 03:12:41.420701+00:00")
    // into plain English in the browser's local time ("Dec 11, 2026
    // at 10:12 p.m."). Falls back to the raw stamp if it will not
    // parse, so the confirm never shows "Invalid Date".
    function friendlyDate(raw) {
        var d = new Date(String(raw).replace(' ', 'T'));
        if (isNaN(d.getTime())) { return String(raw); }
        return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
            ' at ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    }

    // Collapse all whitespace (including &nbsp;) so "Watch  repair" and
    // "Watch repair" compare equal.
    function norm(s) {
        return String(s || '').replace(/\s+/g, ' ').trim();
    }

    // Capitals don't matter when looking for duplicates.
    function nameKey(s) { return norm(s).toLowerCase(); }

    function isDone(item) { return /^(true|1)$/i.test(String(item.Done)); }

    // Lists can share a name. Where they do, add the ID so they can be
    // told apart. entries: [{ id, name }], changed in place.
    function labelLists(entries) {
        var ids = {};
        entries.forEach(function (l) {
            var k = '=' + nameKey(l.name);
            (ids[k] = ids[k] || {})[l.id] = true;
        });
        entries.forEach(function (l) {
            if (Object.keys(ids['=' + nameKey(l.name)]).length > 1) { l.label = l.name + ' (#' + l.id + ')'; }
            else { l.label = l.name; }
        });
        return entries;
    }

    // The lists in the sidebar: [{ id, name }]. title is the full name;
    // the text is shortened by the site.
    function sidebarLists() {
        var seen = {};
        var lists = [];
        Array.prototype.forEach.call(document.querySelectorAll('.lists-wrapper a.listmenu'), function (a) {
            var idEl = a.querySelector('.listid');
            var nameEl = a.querySelector('.listdescription');
            var id = idEl ? idEl.textContent.trim() : '';
            if (!/^\d+$/.test(id) || seen[id]) { return; }
            seen[id] = true;
            lists.push({ id: id, name: (nameEl ? norm(nameEl.getAttribute('title') || nameEl.textContent) : '') || 'List ' + id });
        });
        return lists;
    }

    // Let a link that acts as a button be used like one from the keyboard.
    function asButton(a) {
        a.setAttribute('role', 'button');
        a.addEventListener('keydown', function (e) {
            if (e.key === ' ') { e.preventDefault(); a.click(); }
        });
        return a;
    }

    // Keep Tab inside an open dialog. Returns a function that puts the
    // focus back where it was, to call once the dialog is closed.
    function holdFocus(overlay) {
        var before = document.activeElement;
        overlay.addEventListener('keydown', function (e) {
            if (e.key !== 'Tab') { return; }
            var all = overlay.querySelectorAll('button:not([disabled]), select:not([disabled])');
            if (!all.length) { e.preventDefault(); return; }
            var first = all[0];
            var last = all[all.length - 1];
            var inside = overlay.contains(document.activeElement);
            if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
        });
        return function () {
            if (before && before !== document.body && document.contains(before) && before.focus) { before.focus(); }
        };
    }

    // Decode HTML entities (&amp; -> &, &apos; -> ') so a description
    // from GetItems matches the plain text shown in the search row.
    var _decodeEl = null;
    function decodeEntities(s) {
        s = String(s === undefined || s === null ? '' : s);
        if (s.indexOf('&') === -1) { return s; }
        if (!_decodeEl) { _decodeEl = document.createElement('textarea'); }
        _decodeEl.innerHTML = s;
        return _decodeEl.value;
    }

    function normDecoded(s) {
        return norm(decodeEntities(s));
    }

    // The site's CSRF token, read the same way its own inline script does.
    function getCsrfToken(doc) {
        var input = (doc || document).querySelector('input[name="csrfmiddlewaretoken"]');
        return input ? input.value : null;
    }

    // Validate a View List href: same-origin, one of the list pages, with
    // a numeric ListID. Returns { listHref, listID, listType } or null.
    function parseListHref(href) {
        var url;
        try { url = new URL(href, location.origin); } catch (e) { return null; }
        if (url.origin !== location.origin) { return null; }
        var path = url.pathname.toLowerCase();
        var listType = null;
        if (path === '/shoppinglist.aspx') { listType = 'shopping'; }
        else if (path === '/todolist.aspx') { listType = 'todo'; }
        else if (path === '/pantry.aspx') { listType = 'pantry'; }
        else { return null; }
        var listID = url.searchParams.get('ListID');
        if (!listID || !/^\d+$/.test(listID)) { return null; }
        return { listHref: url.pathname + url.search, listID: listID, listType: listType };
    }

    // fetch with a timeout that covers the whole response, body included.
    // Resolves { r, text }. On timeout it rejects with an error whose
    // .timedOut is true. The caller's options are copied, not changed.
    function fetchText(url, options, ms) {
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, ms || 15000);
        var opts = {};
        Object.keys(options || {}).forEach(function (k) { opts[k] = options[k]; });
        opts.signal = controller.signal;
        return fetch(url, opts).then(function (r) {
            return r.text().then(function (text) {
                clearTimeout(timer);
                return { r: r, text: text };
            });
        }).catch(function (err) {
            clearTimeout(timer);
            if (err && err.name === 'AbortError') {
                var e = new Error('The site did not answer in time.');
                e.timedOut = true;
                throw e;
            }
            throw err;
        });
    }

    // Parse a service reply's JSON text, with a readable error.
    function parseServiceJson(text, name) {
        try { return JSON.parse(text); }
        catch (e) {
            throw new Error(name + ' did not return JSON — the session may have expired. Reload and try again.');
        }
    }

    // Fetch a list page's raw HTML — only used to read its CSRF token.
    function fetchListToken(listHref) {
        return fetchText(listHref, { credentials: 'same-origin' })
            .then(function (res) {
                if (res.r.redirected) {
                    throw new Error('The site sent us to a sign-in page — reload the page and try again.');
                }
                if (!res.r.ok) { throw new Error('List page returned HTTP ' + res.r.status); }
                return res.text;
            })
            .then(function (html) {
                var doc = new DOMParser().parseFromString(html, 'text/html');
                return getCsrfToken(doc);
            });
    }

    // The site's own item fetch. Returns an array of item objects.
    function getItems(listID, listType, token) {
        return fetchText('/Services/GenericService.asmx/GetItems', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json; charset=UTF-8',
                'X-CSRFToken': token,
                'X-Requested-With': 'XMLHttpRequest'
            },
            body: JSON.stringify({ listID: listID, listType: listType })
        }).then(function (res) {
            if (res.r.redirected) {
                throw new Error('The site sent us to a sign-in page — reload the page and try again.');
            }
            if (!res.r.ok) { throw new Error('GetItems returned HTTP ' + res.r.status); }
            return parseServiceJson(res.text, 'GetItems');
        }).then(function (msg) {
            var d = msg && msg.d;
            if (typeof d === 'string') {
                try { d = JSON.parse(d); }
                catch (e) { throw new Error('GetItems came back in a shape I cannot read.'); }
            }
            if (Array.isArray(d)) { return d; }
            if (d && Array.isArray(d.items)) { return d.items; }
            if (d && Array.isArray(d.Items)) { return d.Items; }
            // The usual shape is an object with three arrays:
            // ListCategoryAndProducts ([{ listCategory, categoryProducts }]),
            // InCartProducts (checked off) and ProductsNoCategory. Put them
            // together, keeping the category name on each item.
            //
            // If any of the three is present, each must be an array or null,
            // and at least one must be an array. Anything else is an error:
            // reading it as an empty list would make a failed delete look
            // like it worked.
            var bucketKeys = ['ListCategoryAndProducts', 'InCartProducts', 'ProductsNoCategory'];
            var hasBucketKey = d && typeof d === 'object' && bucketKeys.some(function (k) { return k in d; });
            if (hasBucketKey) {
                var badBucket = bucketKeys.some(function (k) {
                    return (k in d) && d[k] !== null && !Array.isArray(d[k]);
                });
                var anyArray = bucketKeys.some(function (k) { return Array.isArray(d[k]); });
                if (badBucket || !anyArray) {
                    throw new Error('GetItems came back in a shape I cannot read.');
                }
            }
            if (hasBucketKey) {
                var items = [];
                if (Array.isArray(d.ListCategoryAndProducts)) {
                    d.ListCategoryAndProducts.forEach(function (entry) {
                        var prods = entry && entry.categoryProducts;
                        if (!Array.isArray(prods)) { return; }
                        var catName = entry.listCategory && entry.listCategory.Description;
                        prods.forEach(function (prod) {
                            if (prod && typeof prod === 'object') {
                                if (catName) { prod.CategoryName = catName; }
                                items.push(prod);
                            }
                        });
                    });
                }
                if (Array.isArray(d.InCartProducts)) {
                    d.InCartProducts.forEach(function (prod) {
                        if (prod && typeof prod === 'object') { items.push(prod); }
                    });
                }
                if (Array.isArray(d.ProductsNoCategory)) {
                    d.ProductsNoCategory.forEach(function (prod) {
                        if (prod && typeof prod === 'object') { items.push(prod); }
                    });
                }
                return items;
            }
            if (d && typeof d === 'object') {
                // A single item object only counts if it carries a known
                // item key. Anything else is an unreadable shape, not a
                // one-item list — wrapping it would fake an "already gone".
                if ('ID' in d || 'GUID' in d || 'id' in d || 'guid' in d ||
                        'Description' in d || 'description' in d) { return [d]; }
                throw new Error('GetItems came back in a shape I cannot read. ' +
                    'Top-level keys: ' + Object.keys(d).join(', ') + '.');
            }
            throw new Error('GetItems came back in a shape I cannot read.');
        });
    }

    function itemDescription(item) {
        return item.Description || item.description || item.ItemDescription || '';
    }

    function itemId(item) {
        var v = item.ID || item.Id || item.id;
        return (v === undefined || v === null) ? '' : String(v);
    }

    function itemGuid(item) {
        return String(item.GUID || item.Guid || item.guid || '');
    }

    // The lists an item can be moved to: [{ ID, productID, Description,
    // Type, ProductCategoryID }]. Type is "Shopping List" or "Pantry List".
    function getMoveDestinations(productID, listType, token) {
        return fetchText('/Services/GenericService.asmx/GetListsForMoveAndCopy', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json; charset=UTF-8',
                'X-CSRFToken': token,
                'X-Requested-With': 'XMLHttpRequest'
            },
            body: JSON.stringify({ productID: productID, listType: listType })
        }).then(function (res) {
            if (res.r.redirected) {
                throw new Error('The site sent us to a sign-in page — reload the page and try again.');
            }
            if (!res.r.ok) { throw new Error('GetListsForMoveAndCopy returned HTTP ' + res.r.status); }
            return parseServiceJson(res.text, 'GetListsForMoveAndCopy');
        }).then(function (msg) {
            var d = msg && msg.d;
            if (typeof d === 'string') {
                try { d = JSON.parse(d); }
                catch (e) { throw new Error('GetListsForMoveAndCopy came back in a shape I cannot read.'); }
            }
            if (Array.isArray(d)) { return d; }
            throw new Error('GetListsForMoveAndCopy came back in a shape I cannot read.');
        });
    }

    // Read-only: does the list already have an item with this name?
    // true / false, or null if it could not be checked.
    function checkDuplicateOnList(listID, listType, description, token) {
        return getItems(listID, listType, token).then(function (items) {
            // description is already decoded; only the reply needs it.
            var want = nameKey(description);
            for (var i = 0; i < items.length; i++) {
                if (nameKey(decodeEntities(itemDescription(items[i]))) === want) { return true; }
            }
            return false;
        }).catch(function () { return null; });
    }

    // Read-only: GUIDs of items on a list with this name, or null if the
    // list could not be read. Taken before a move, for verifyMove.
    function getDuplicateGuids(listID, listType, description, token) {
        return getItems(listID, listType, token).then(function (items) {
            var want = nameKey(description);
            var guids = [];
            items.forEach(function (item) {
                if (nameKey(decodeEntities(itemDescription(item))) === want) {
                    guids.push(itemGuid(item)); // '' if it has none: still a duplicate
                }
            });
            return guids;
        }).catch(function () { return null; });
    }

    // Move destinations. The server returns every list (shopping +
    // pantry); the picker shows Shopping Lists only, A-Z. Asked for each
    // time, so a list added, renamed or deleted elsewhere is up to date.
    function loadMoveDestinations(entry) {
        // Ask with the resolved item's own IDs: the open list may be empty
        // or a different type.
        if (!entry || !entry.id) {
            return Promise.reject(new Error('Could not resolve the item to ask about destinations.'));
        }
        if (!entry.token) {
            return Promise.reject(new Error('Could not find the page security token — reload the page and try again.'));
        }
        return getMoveDestinations(entry.id, entry.listType || 'shopping', entry.token).then(function (lists) {
            return labelLists(lists.filter(function (l) {
                return l && (l.Type === 'Shopping List');
            }).map(function (l) {
                return { id: String(l.ID), name: decodeEntities(l.Description) || ('List ' + l.ID) };
            })).sort(function (a, b) {
                return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
            });
        });
    }

    // Where the last successful move went, picked again next time so
    // several moves in a row are quick.
    var lastMoveDest = '';

    // One Delete or Move at a time, across all rows. Set when an action
    // starts (including while a dialog is open), cleared on every way out.
    var actionBusy = false;

    // Only the latest Move click may show a dialog.
    var modalSeq = 0;

    // A small message at the top of the page. It goes away after a few
    // seconds, or on a click.
    function showToast(message) {
        var old = document.getElementById('oom-move-toast');
        if (old) { old.remove(); }
        var toast = document.createElement('div');
        toast.id = 'oom-move-toast';
        toast.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:10000;background:#2e7d32;color:#fff;padding:10px 16px;border-radius:6px;box-shadow:0 2px 12px rgba(0,0,0,0.3);font-size:14px;cursor:pointer;';
        toast.style.maxWidth = '90vw';
        toast.style.wordBreak = 'break-word';
        toast.setAttribute('role', 'status');
        toast.textContent = message;
        toast.title = 'Click to dismiss';
        toast.addEventListener('click', function () { toast.remove(); });
        document.body.appendChild(toast);
        window.setTimeout(function () { if (toast.parentNode) { toast.remove(); } }, 5000);
    }

    // The Move dialog for one row: pick a list, then Move. The dialog is
    // the confirmation.
    function openMoveModal(list, description, listName, row, onRemoved) {
        if (actionBusy) { return Promise.resolve(); }
        actionBusy = true;
        var modalRun = ++modalSeq;
        return resolveRow(row, list, description, 'Move').then(function (entry) {
            if (modalRun !== modalSeq) { return; } // a newer Move click owns the dialog
            var item = entry.item || {};
            var created = item.Created || item.created || '';
            var extras = itemExtras(item).map(decodeEntities);
            var details = 'From your <strong style="color:#4db6ac;">' + escapeHtml(listName) + '</strong> list' +
                (created ? ' &middot; Added ' + escapeHtml(friendlyDate(created)) : '') +
                extras.map(function (x) { return ' &middot; ' + escapeHtml(x); }).join('');
            var overlay = document.createElement('div');
            overlay.id = 'oom-move-modal';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9999;display:flex;align-items:center;justify-content:center;';
            overlay.innerHTML =
                '<div role="dialog" aria-modal="true" aria-label="Move item" style="background:#fff;border-radius:8px;padding:18px 20px;max-width:420px;width:90%;max-height:85vh;overflow:auto;overflow-wrap:anywhere;box-sizing:border-box;box-shadow:0 4px 24px rgba(0,0,0,0.3);font-size:14px;color:#222;">' +
                '<div style="font-weight:bold;margin-bottom:6px;">Move &ldquo;' + escapeHtml(description) + '&rdquo; to&hellip;</div>' +
                '<div style="color:#666;font-size:12px;margin-bottom:12px;">' + details + '</div>' +
                '<select id="oom-modal-dest" aria-label="Move to list" style="width:100%;height:38px !important;line-height:1.4 !important;padding:6px 8px;margin-bottom:8px;box-sizing:border-box;font-size:14px;"><option value="">Loading lists&hellip;</option></select>' +
                '<div id="oom-modal-dup" role="status" style="color:#b71c1c;font-size:12px;min-height:16px;margin-bottom:12px;"></div>' +
                '<div style="text-align:right;">' +
                '<button id="oom-modal-cancel" type="button" style="padding:7px 14px;margin-right:8px;background:#fff;border:1px solid #ccc;border-radius:4px;cursor:pointer;font-size:14px;">Cancel</button>' +
                '<button id="oom-modal-go" type="button" style="padding:7px 14px;background:#4db6ac;border:1px solid #4db6ac;border-radius:4px;color:#fff;cursor:pointer;font-size:14px;">Move</button>' +
                '</div></div>';
            var restoreFocus = holdFocus(overlay);
            document.body.appendChild(overlay);
            var sel = overlay.querySelector('#oom-modal-dest');
            var dupEl = overlay.querySelector('#oom-modal-dup');
            var goBtn = overlay.querySelector('#oom-modal-go');
            var cancelBtn = overlay.querySelector('#oom-modal-cancel');
            // Once the move is sent, Escape, Cancel and a click outside do
            // nothing: closing the dialog would not stop the move.
            var moving = false;
            function closeModal(force) {
                if (moving && force !== true) { return; }
                overlay.remove();
                document.removeEventListener('keydown', onKey);
                actionBusy = false;
                restoreFocus();
            }
            overlay._oomClose = closeModal; // lets the error path below detach onKey too
            function onKey(e) {
                if (e.key === 'Escape') { closeModal(); }
            }
            cancelBtn.addEventListener('click', function () { closeModal(); });
            // Only close if the press also started on the backdrop, so a
            // drag out of the dialog doesn't close it.
            var downTarget = null;
            overlay.addEventListener('mousedown', function (e) { downTarget = e.target; });
            overlay.addEventListener('click', function (e) {
                if (e.target === overlay && downTarget === overlay) { closeModal(); }
                downTarget = null;
            });
            document.addEventListener('keydown', onKey);
            // The Move button follows the duplicate check: disabled while
            // checking or with no list picked, "Move anyway" when the list
            // already has the item.
            var goState = 'none';
            function setGoState(state) {
                if (moving) { return; }
                goState = state;
                if (state === 'checking') { goBtn.disabled = true; goBtn.textContent = 'Checking\u2026'; }
                // An unchecked list might have it too, so it says the same.
                else if (state === 'duplicate' || state === 'unchecked') { goBtn.disabled = false; goBtn.textContent = 'Move anyway'; }
                else if (state === 'ready') { goBtn.disabled = false; goBtn.textContent = 'Move'; }
                else { goBtn.disabled = true; goBtn.textContent = 'Move'; }
            }
            setGoState('none'); // until a destination is picked and checked
            var checkSeq = 0;
            function updateDupNote() {
                var destID = sel.value;
                var destName = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex].textContent : '';
                if (!destID) { dupEl.textContent = ''; setGoState('none'); return; }
                var mySeq = ++checkSeq;
                dupEl.textContent = 'Checking ' + destName + '\u2026';
                setGoState('checking');
                checkDuplicateOnList(destID, 'shopping', description, entry.token).then(function (dup) {
                    if (mySeq !== checkSeq || sel.value !== destID) { return; } // superseded
                    if (dup === true) {
                        dupEl.innerHTML = '<strong>' + escapeHtml(destName) + '</strong> already has an item called "' + escapeHtml(description) + '".';
                        setGoState('duplicate');
                    } else if (dup === null) {
                        dupEl.innerHTML = 'Could not check <strong>' + escapeHtml(destName) + '</strong> for duplicates.';
                        setGoState('unchecked');
                    } else {
                        dupEl.textContent = '';
                        setGoState('ready');
                    }
                });
            }
            sel.addEventListener('change', updateDupNote);
            cancelBtn.focus();
            loadMoveDestinations(entry).then(function (destinations) {
                // The item's own list is shown but can't be picked.
                var sourceID = String(entry.listID);
                sel.innerHTML = '';
                var firstEnabled = null;
                var kept = false;
                destinations.forEach(function (l) {
                    var opt = document.createElement('option');
                    opt.value = l.id;
                    opt.textContent = l.label;
                    if (String(l.id) === sourceID) {
                        opt.disabled = true;
                    } else {
                        if (!firstEnabled) { firstEnabled = opt; }
                        if (lastMoveDest && String(lastMoveDest) === String(l.id)) { kept = true; }
                    }
                    sel.appendChild(opt);
                });
                if (!firstEnabled) {
                    sel.innerHTML = '';
                    var opt = document.createElement('option');
                    opt.value = '';
                    opt.textContent = 'No other shopping lists';
                    sel.appendChild(opt);
                } else if (kept) {
                    sel.value = lastMoveDest;
                    sel.focus(); // not Move: a repeated Enter must not move anything
                } else {
                    // Nothing remembered: ask for a list instead of
                    // defaulting to the first one.
                    var ph = document.createElement('option');
                    ph.value = '';
                    ph.textContent = 'Pick a list…';
                    sel.insertBefore(ph, sel.firstChild);
                    sel.value = '';
                    sel.focus();
                }
                updateDupNote();
            }).catch(function (err) {
                sel.innerHTML = '';
                var opt = document.createElement('option');
                opt.value = '';
                opt.textContent = 'Could not load lists';
                sel.appendChild(opt);
                dupEl.textContent = 'Could not load the destination lists. Close this and click Move again to retry.';
                setGoState('none');
                if (window.console) { console.info('[OOM] Move destinations failed:', err && err.message); }
            });
            goBtn.addEventListener('click', function () {
                var destID = sel.value;
                var destName = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex].textContent : '';
                if (!destID) {
                    sel.focus();
                    return;
                }
                if (String(entry.listID) === String(destID)) {
                    dupEl.innerHTML = "It's already in the <strong>" + escapeHtml(destName) + "</strong> list. Pick a different destination.";
                    return;
                }
                // An outcome the script can't confirm: the dialog closes
                // instead of inviting a blind retry.
                function unclear(message) {
                    var e = new Error(message);
                    e.unclear = true;
                    return e;
                }
                moving = true;
                goBtn.disabled = true;
                cancelBtn.disabled = true;
                sel.disabled = true;
                goBtn.textContent = 'Moving\u2026';
                // What the list has under this name before the move, so
                // verifyMove can tell the moved item from an older one.
                getDuplicateGuids(destID, 'shopping', description, entry.token).then(function (baseline) {
                    // The dialog's own check failed or is out of date, and
                    // this one found a duplicate: say so and wait for
                    // "Move anyway" instead of moving without a warning.
                    if (baseline === null && goState === 'ready') {
                        moving = false;
                        cancelBtn.disabled = false;
                        sel.disabled = false;
                        dupEl.innerHTML = 'Could not check <strong>' + escapeHtml(destName) + '</strong> for duplicates.';
                        setGoState('unchecked');
                        return null;
                    }
                    if (baseline && baseline.length > 0 && goState !== 'duplicate') {
                        moving = false;
                        cancelBtn.disabled = false;
                        sel.disabled = false;
                        dupEl.innerHTML = '<strong>' + escapeHtml(destName) + '</strong> already has an item called "' + escapeHtml(description) + '".';
                        setGoState('duplicate');
                        return null;
                    }
                    return recheck(entry, description).then(function () { return moveEntry(entry, destID); }).then(function (result) {
                        if (result === 'ok') { return entry; } // confirmed by the response
                        // Anything else, including a timeout: read both lists
                        // again. The move may have happened, so it is never
                        // sent twice.
                        var timedOut = result === 'timeout';
                        var lead = timedOut ? 'The site did not answer. ' : '';
                        return verifyMove(entry, destID, description, baseline).then(function (v) {
                            if (v === 'ok' || v === 'ok-new-id') {
                                if (v === 'ok-new-id' && window.console) {
                                    console.info('[OOM] Move kept the name but the item got a new ID on ' + destName);
                                }
                                return entry; // verified moved
                            }
                            var check = ' Check ' + listName + ' and ' + destName + ' to see where it is.';
                            if (v === 'both') {
                                throw unclear(lead + 'The move only partly went through — "' + description +
                                    '" may now be on both ' + listName + ' and ' + destName + '.' + check);
                            }
                            if (v === 'maybe-both') {
                                throw unclear(lead + 'The entry is still on ' + listName + ', and ' + destName +
                                    ' has an item called "' + description + '" — it may be a new copy.' + check);
                            }
                            if (v === 'failed') {
                                if (timedOut) {
                                    throw unclear(lead + 'The entry still shows on ' + listName +
                                        ', but the site may still be working on it.' + check);
                                }
                                throw new Error('The move did not go through — the entry is still on ' + listName + '.');
                            }
                            if (v === 'name-clash') {
                                throw unclear(lead + 'Could not confirm the move. ' + destName +
                                    ' already had an item called "' + description +
                                    '", so finding that name there proves nothing.' + check);
                            }
                            if (v === 'name-unchecked') {
                                throw unclear(lead + 'Could not confirm the move. ' + destName + ' has an item called "' +
                                    description + '", but the script could not check beforehand whether it was already there.' + check);
                            }
                            throw unclear(lead + 'Could not confirm the move.' + check);
                        });
                    });
                }).then(function (movedEntry) {
                    if (!movedEntry) { return; }
                    lastMoveDest = destID;
                    moving = false;
                    closeModal(true);
                    try { onRemoved(row, movedEntry, { id: destID, name: destName }); } catch (e) { /* best-effort: the move succeeded */ }
                    showToast('Moved "' + description + '" from ' + listName + ' to ' + destName + '.');
                    // Moved onto the list being viewed: show it there.
                    if (String(destID) === String(activeList().id)) { refreshViewedList(); }
                }).catch(function (err) {
                    moving = false;
                    if (err && err.unclear) {
                        closeModal(true);
                    } else {
                        goBtn.disabled = false;
                        cancelBtn.disabled = false;
                        sel.disabled = false;
                        updateDupNote(); // restores Move / Move anyway
                    }
                    window.alert('Could not move "' + description + '": ' + err.message);
                });
            });
        }).catch(function (err) {
            if (modalRun !== modalSeq) { return; } // a newer Move click owns the dialog
            var openModal = document.getElementById('oom-move-modal');
            if (openModal && openModal._oomClose) { openModal._oomClose(true); }
            else if (openModal) { openModal.remove(); }
            actionBusy = false;
            if (err.cancelled) { return; }
            window.alert('Could not move "' + description + '": ' + err.message);
        });
    }

    // Redraw the list being viewed with the site's own code, so an item
    // moved onto it appears without a reload. Best effort: the site can be
    // slow to show changes.
    function refreshViewedList() {
        try {
            if (window.ListEngine && typeof window.ListEngine.doBindListItems === 'function') {
                window.ListEngine.doBindListItems(true, null);
            }
        } catch (e) { /* best-effort */ }
    }

    function itemAdded(item) { return String(item.Created || item.created || ''); }

    // Details worth showing to tell copies apart; defaults are left out.
    function itemExtras(item) {
        var extra = [];
        if (isDone(item)) { extra.push('Checked off'); }
        if (item.Quantity && Number(item.Quantity) !== 1) { extra.push('Qty ' + item.Quantity); }
        if (Number(item.Price)) { extra.push('$' + Number(item.Price).toFixed(2)); }
        if (item.CategoryName) { extra.push(item.CategoryName); }
        if (item.Note) { extra.push('Note: ' + String(item.Note).slice(0, 80)); }
        return extra;
    }

    // Read several shopping lists, three at a time so the site isn't
    // flooded. lists: [{ listID, listHref }]. onList(list, items) runs as
    // each one arrives; items is null if it couldn't be read. Stops
    // starting new reads once alive() is false.
    function readLists(lists, alive, onList) {
        var token = getCsrfToken(document);
        var next = 0;
        function worker(tok) {
            if (next >= lists.length || !alive()) { return Promise.resolve(); }
            var list = lists[next++];
            return getItems(list.listID, 'shopping', tok).catch(function () { return null; }).then(function (items) {
                if (!alive()) { return; }
                onList(list, items);
                return worker(tok);
            });
        }
        return (token ? Promise.resolve(token) : (lists.length ? fetchListToken(lists[0].listHref) : Promise.resolve('')))
            .then(function (tok) {
                if (lists.length && !tok) { throw new Error('Could not find the page security token — reload the page and try again.'); }
                return Promise.all([worker(tok), worker(tok), worker(tok)]);
            });
    }

    // Cross out a done item's name, the way the site's own lists do.
    function strike(el, done) {
        el.style.textDecoration = done ? 'line-through' : '';
        el.style.color = done ? '#777' : '';
    }

    // The delete confirmation. A long list of copies scrolls and the
    // buttons always stay in view.
    // o: { title, keep: [copy], del: [copy], warn, go }, where copy is
    // { name, listName, item }. Resolves true to delete, false to cancel.
    function confirmDelete(o) {
        function lines(copies, heading, colour) {
            if (!copies.length) { return ''; }
            return '<div style="border-left:4px solid ' + colour + ';padding:2px 0 2px 12px;margin:0 0 14px;">' +
                (heading ? '<div style="font-weight:bold;font-size:12px;color:' + colour + ';margin-bottom:4px;">' + heading + '</div>' : '') +
                copies.map(function (copy) {
                    var when = itemAdded(copy.item);
                    var details = (when ? ['Added ' + friendlyDate(when)] : []).concat(itemExtras(copy.item).map(decodeEntities));
                    return '<div class="oom-confirm-copy" style="margin-bottom:8px;overflow-wrap:anywhere;">' +
                        '<span style="' + (isDone(copy.item) ? 'text-decoration:line-through;color:#777;' : '') + '">' + escapeHtml(copy.name) + '</span>' +
                        ' on <strong>' + escapeHtml(copy.listName) + '</strong>' +
                        '<div style="color:#666;font-size:12px;">' + escapeHtml(details.join(' \u00b7 ')) + '</div></div>';
                }).join('') + '</div>';
        }
        return new Promise(function (resolve) {
            var overlay = document.createElement('div');
            overlay.id = 'oom-confirm';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9999;display:flex;align-items:center;justify-content:center;';
            overlay.innerHTML =
                '<div role="alertdialog" aria-modal="true" aria-label="Confirm delete" style="display:flex;flex-direction:column;background:#fff;border-radius:8px;padding:18px 20px;max-width:460px;width:90%;max-height:85vh;box-sizing:border-box;box-shadow:0 4px 24px rgba(0,0,0,0.3);font-size:14px;line-height:1.4;color:#222;">' +
                '<div style="font-weight:bold;font-size:16px;margin-bottom:14px;overflow-wrap:anywhere;">' + escapeHtml(o.title) + '</div>' +
                '<div style="overflow:auto;flex:0 1 auto;min-height:0;">' +
                lines(o.keep, 'KEEP', '#2b8a80') + lines(o.del, o.keep.length ? 'DELETE' : '', '#c0392b') + '</div>' +
                (o.warn ? '<div class="oom-confirm-warn" style="background:#fff4e5;border:1px solid #f0b45b;border-radius:4px;padding:8px 12px;margin-bottom:14px;">' + escapeHtml(o.warn) + '</div>' : '') +
                '<div style="text-align:right;">' +
                '<button type="button" class="oom-confirm-cancel" style="padding:7px 14px;margin-right:8px;background:#fff;border:1px solid #ccc;border-radius:4px;color:#222;cursor:pointer;font-size:14px;">Cancel</button>' +
                '<button type="button" class="oom-confirm-go" style="padding:7px 14px;background:#c0392b;border:1px solid #c0392b;border-radius:4px;color:#fff;cursor:pointer;font-size:14px;">' + escapeHtml(o.go) + '</button>' +
                '</div></div>';
            var restoreFocus = holdFocus(overlay);
            function finish(answer) {
                overlay.remove();
                document.removeEventListener('keydown', onKey);
                restoreFocus();
                resolve(answer);
            }
            function onKey(e) { if (e.key === 'Escape') { finish(false); } }
            var goBtn = overlay.querySelector('.oom-confirm-go');
            var cancelBtn = overlay.querySelector('.oom-confirm-cancel');
            goBtn.addEventListener('click', function () { finish(true); });
            cancelBtn.addEventListener('click', function () { finish(false); });
            var downTarget = null;
            overlay.addEventListener('mousedown', function (e) { downTarget = e.target; });
            overlay.addEventListener('click', function (e) {
                if (e.target === overlay && downTarget === overlay) { finish(false); }
            });
            document.addEventListener('keydown', onKey);
            document.body.appendChild(overlay);
            // A stray or repeated Enter must not delete.
            cancelBtn.focus();
        });
    }

    // Ask which of several same-named copies to act on. Shows what tells
    // them apart, newest first. Resolves the chosen item. Nothing is
    // changed here: Move and Delete still show their own dialog after.
    function chooseCopy(items, description, verb) {
        // Move sends only the ID, so copies that share one can't be told
        // apart by the site.
        var ids = {};
        items.forEach(function (item) { ids[itemId(item)] = true; });
        if (ids['']) {
            return Promise.reject(new Error('A copy of "' + description +
                '" has no ID, so the script can\'t tell the copies apart. Use the list itself.'));
        }
        if (Object.keys(ids).length !== items.length) {
            return Promise.reject(new Error('The copies of "' + description +
                '" share an ID, so the script can\'t tell them apart. Use the list itself.'));
        }
        var added = itemAdded;
        var sorted = items.slice().sort(function (a, b) {
            return added(a) < added(b) ? 1 : (added(a) > added(b) ? -1 : 0);
        });
        return new Promise(function (resolve, reject) {
            var overlay = document.createElement('div');
            overlay.id = 'oom-copy-modal';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9999;display:flex;align-items:center;justify-content:center;';
            overlay.innerHTML =
                '<div role="dialog" aria-modal="true" aria-label="Which copy?" style="background:#fff;border-radius:8px;padding:18px 20px;max-width:420px;width:90%;max-height:85vh;overflow:auto;box-sizing:border-box;box-shadow:0 4px 24px rgba(0,0,0,0.3);font-size:14px;color:#222;">' +
                '<div style="font-weight:bold;margin-bottom:12px;overflow-wrap:anywhere;">' + verb + ' which &ldquo;' + escapeHtml(description) + '&rdquo;?</div>' +
                sorted.map(function (item, i) {
                    var extra = itemExtras(item).concat('ID ' + itemId(item));
                    var end = sorted.length - 1;
                    var tag = !added(sorted[end]) ? '' : // a date is missing: don't guess
                        (i === 0 && added(item) !== added(sorted[1]) ? ' (newest)' :
                            (i === end && added(item) !== added(sorted[end - 1]) ? ' (oldest)' : ''));
                    return '<button type="button" class="oom-copy" style="display:block;width:100%;box-sizing:border-box;margin:0 0 8px;padding:8px 12px;background:#fff;border:1px solid #4db6ac;border-radius:4px;text-align:left;cursor:pointer;font-size:14px;line-height:1.4;color:#222;">' +
                        (added(item) ? 'Added ' + escapeHtml(friendlyDate(added(item))) + tag : 'Date added unknown') +
                        '<span style="display:block;color:#666;font-size:12px;overflow-wrap:anywhere;">' + escapeHtml(decodeEntities(extra.join(' \u00b7 '))) + '</span></button>';
                }).join('') +
                '<div style="text-align:right;margin-top:12px;"><button type="button" class="oom-copy-cancel" style="padding:7px 14px;background:#fff;border:1px solid #ccc;border-radius:4px;cursor:pointer;font-size:14px;">Cancel</button></div></div>';
            var restoreFocus = holdFocus(overlay);
            function close() {
                overlay.remove();
                document.removeEventListener('keydown', onKey);
                restoreFocus();
            }
            function cancel() {
                close();
                var e = new Error('Cancelled.');
                e.cancelled = true;
                reject(e);
            }
            function onKey(e) { if (e.key === 'Escape') { cancel(); } }
            var buttons = overlay.querySelectorAll('.oom-copy');
            sorted.forEach(function (item, i) {
                buttons[i].addEventListener('click', function () { close(); resolve(item); });
            });
            overlay.querySelector('.oom-copy-cancel').addEventListener('click', cancel);
            var downTarget = null;
            overlay.addEventListener('mousedown', function (e) { downTarget = e.target; });
            overlay.addEventListener('click', function (e) {
                if (e.target === overlay && downTarget === overlay) { cancel(); }
            });
            document.addEventListener('keydown', onKey);
            document.body.appendChild(overlay);
            overlay.querySelector('.oom-copy-cancel').focus();
        });
    }

    // Resolve one search result to the entry on its home list, through
    // GetItems. Resolves { id, guid, listID, listType, token } or rejects
    // with a human-readable reason.
    // If the name is on the list more than once, asks which copy; if that
    // is cancelled, the rejection has .cancelled set.
    // guid: the exact copy, when the caller already knows it.
    function resolveEntry(list, description, verb, guid) {
        var token = getCsrfToken(document);
        var tokenPromise = token ? Promise.resolve(token) : fetchListToken(list.listHref);
        return tokenPromise.then(function (tok) {
            if (!tok) {
                throw new Error('Could not find the page security token — reload the page and try again.');
            }
            return getItems(list.listID, list.listType, tok).then(function (items) {
                var want = norm(description); // page text: already decoded
                var matches = items.filter(function (item) {
                    return normDecoded(itemDescription(item)) === want;
                });
                // Dedupe by GUID: the same entry twice is one entry,
                // not a duplicate.
                var seen = {};
                var unique = [];
                matches.forEach(function (item) {
                    var g = itemGuid(item);
                    if (!g || !seen[g]) { unique.push(item); if (g) { seen[g] = true; } }
                });
                if (guid) {
                    unique = unique.filter(function (item) { return itemGuid(item) === guid; });
                }
                if (unique.length === 0) {
                    throw new Error('Could not find "' + description +
                        '" on its list — it may already be gone.');
                }
                if (unique.length === 1) {
                    // Move sends only the ID, so an ID shared with another
                    // item on the list could act on the wrong one.
                    var shared = items.some(function (item) {
                        return itemId(item) === itemId(unique[0]) && itemGuid(item) !== itemGuid(unique[0]);
                    });
                    if (shared) {
                        throw new Error('"' + description + '" shares an ID with another item on its list, ' +
                            'so the script can\'t tell them apart. Use the list itself.');
                    }
                    return unique[0];
                }
                // Several copies on this list: ask which one.
                return chooseCopy(unique, description, verb);
            }).then(function (item) {
                var id = itemId(item);
                var guid = itemGuid(item);
                if (!id || !guid) {
                    throw new Error('Found the entry but not its IDs — the list data may have changed.');
                }
                return { id: id, guid: guid, listID: list.listID, listType: list.listType, token: tok, item: item };
            });
        });
    }

    // Resolve a result row. Find duplicates rows bring their own lookup,
    // which knows the other copies on screen.
    function resolveRow(row, list, description, verb) {
        return row._oomResolve ? row._oomResolve(verb) : resolveEntry(list, description, verb, row._oomGuid);
    }

    // Just before acting: is the entry still what the dialog showed?
    // Read-only. Rejects, with .unclear set, if it changed or is gone.
    function recheck(entry, description) {
        return getItems(entry.listID, entry.listType, entry.token).then(function (items) {
            var same = items.some(function (item) {
                return itemGuid(item) === entry.guid && itemId(item) === entry.id &&
                    normDecoded(itemDescription(item)) === norm(description) && isDone(item) === isDone(entry.item);
            });
            if (same) { return entry; }
            var e = new Error('"' + description + '" changed or was removed while the box was open, so the script stopped. ' +
                'Refresh the results and try again.');
            e.unclear = true;
            throw e;
        });
    }

    // POST the delete. Resolves 'ok' only when the response proves it
    // (msg.d === true), or 'ambiguous' when the response cannot prove
    // success either way — the caller then verifies by re-reading the
    // list. Never retried automatically.
    function deleteEntry(entry) {
        return fetchText('/Services/GenericService.asmx/DeleteItem', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json; charset=UTF-8',
                'X-CSRFToken': entry.token,
                'X-Requested-With': 'XMLHttpRequest'
            },
            body: JSON.stringify({
                id: entry.id,
                GUID: entry.guid,
                listID: entry.listID,
                listType: entry.listType
            })
        }, 20000).then(function (res) {
            if (res.r.redirected) { return 'ambiguous'; } // usually signed out
            // A server error can arrive after the change was made, so the
            // caller verifies. A gateway error means no answer came back.
            if (res.r.status >= 502 && res.r.status <= 504) { return 'timeout'; }
            if (!res.r.ok) { return 'ambiguous'; }
            var text = res.text;
            if (!text) { return 'ambiguous'; } // empty body: void WebMethod
            var msg = null;
            try { msg = JSON.parse(text); } catch (e) { return 'ambiguous'; }
            if (!msg || typeof msg !== 'object' || !('d' in msg)) { return 'ambiguous'; }
            if (msg.d === true) { return 'ok'; }
            return 'ambiguous'; // null, false, etc. prove nothing — verify
        }, function (err) {
            // Timed out or no response: the request may still have
            // reached the site, so the caller verifies.
            if (window.console) { console.info('[OOM] No answer from the site:', err && err.message); }
            return 'timeout';
        });
    }

    // Ambiguous response? Re-fetch the list and check whether the GUID is
    // still there. This is a read, not a retry of the delete.
    function verifyDeletion(entry) {
        return getItems(entry.listID, entry.listType, entry.token)
            .then(function (items) {
                var stillThere = items.some(function (item) {
                    return itemGuid(item) === entry.guid;
                });
                return stillThere ? 'failed' : 'ok';
            })
            .catch(function () { return 'ambiguous'; });
    }

    // Delete one resolved entry and make sure it is gone. Resolves the
    // entry, or rejects saying what is and isn't known. Never retries.
    function deleteAndVerify(entry) {
        return deleteEntry(entry).then(function (result) {
            if (result === 'ok') { return entry; } // confirmed by the response
            // Anything else, including a timeout: look for its GUID. The
            // delete may have happened, so it is never sent twice.
            var timedOut = result === 'timeout';
            return verifyDeletion(entry).then(function (v) {
                if (v === 'ok') { return entry; } // verified gone
                if (v === 'failed' && !timedOut) {
                    throw new Error('The delete did not go through — the entry is still on the list.');
                }
                if (v === 'failed') {
                    throw new Error('The site did not answer. The entry still shows on the list, ' +
                        'but the site may still be working on it. Reload the page and open the list to see whether it is gone.');
                }
                throw new Error((timedOut ? 'The site did not answer. ' : '') +
                    'Could not confirm the delete. Reload the page and open the list to see whether it is gone.');
            });
        });
    }

    // POST the move. Like deleteEntry, anything but an exact true is
    // unproven. Returns 'ok', 'ambiguous' or 'timeout'.
    function moveEntry(entry, destID) {
        return fetchText('/Services/GenericService.asmx/MoveItem', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json; charset=UTF-8',
                'X-CSRFToken': entry.token,
                'X-Requested-With': 'XMLHttpRequest'
            },
            body: JSON.stringify({
                oldListID: entry.listID,
                newListID: destID,
                itemID: entry.id
            })
        }, 20000).then(function (res) {
            if (res.r.redirected) { return 'ambiguous'; } // usually signed out
            // A server error can arrive after the change was made, so the
            // caller verifies. A gateway error means no answer came back.
            if (res.r.status >= 502 && res.r.status <= 504) { return 'timeout'; }
            if (!res.r.ok) { return 'ambiguous'; }
            var text = res.text;
            if (!text) { return 'ambiguous'; } // empty body: void WebMethod
            var msg = null;
            try { msg = JSON.parse(text); } catch (e) { return 'ambiguous'; }
            if (!msg || typeof msg !== 'object' || !('d' in msg)) { return 'ambiguous'; }
            if (msg.d === true) { return 'ok'; }
            return 'ambiguous'; // null, false, etc. prove nothing — verify
        }, function (err) {
            // Timed out or no response: the request may still have
            // reached the site, so the caller verifies.
            if (window.console) { console.info('[OOM] No answer from the site:', err && err.message); }
            return 'timeout';
        });
    }

    // Ambiguous MoveItem response? Re-fetch both lists. The source must
    // no longer have the GUID; the destination must have the GUID (ID
    // preserved) or at least the same description (ID changed). This is
    // a read, not a retry of the move. Returns 'ok' (GUID on the
    // destination), 'ok-new-id' (name on the destination, GUID not —
    // the item kept its name but got a new ID), 'failed' (GUID still
    // on the source), or 'ambiguous' (could not confirm).
    //
    // baseline is the GUIDs of same-name items on the destination BEFORE
    // the move, or null if that couldn't be read. A name match there only
    // counts as the moved item if its GUID is new; otherwise the result is
    // 'name-clash' (it was there already) or 'name-unchecked' (can't tell).
    // If the entry is still on the source, a copy on the destination
    // returns 'both', or 'maybe-both' when that can't be told.
    function verifyMove(entry, destID, description, baseline) {
        var want = norm(description); // page text: already decoded
        function onDest(destItems) {
            if (destItems.some(function (item) { return itemGuid(item) === entry.guid; })) { return 'guid'; }
            var named = destItems.filter(function (item) { return normDecoded(itemDescription(item)) === want; });
            if (!named.length) { return ''; }
            if (baseline === null || baseline === undefined) { return 'name-unknown'; }
            var fresh = named.some(function (item) {
                var g = itemGuid(item);
                return g && baseline.indexOf(g) === -1;
            });
            if (fresh) { return 'new'; }
            // An item with no GUID can't be told apart from the moved one.
            return named.every(itemGuid) ? 'old' : 'name-unknown';
        }
        return getItems(entry.listID, entry.listType, entry.token).then(function (sourceItems) {
            var stillOnSource = sourceItems.some(function (item) {
                return itemGuid(item) === entry.guid;
            });
            return getItems(destID, 'shopping', entry.token).then(function (destItems) {
                var found = onDest(destItems);
                if (stillOnSource) {
                    if (found === 'guid' || found === 'new') { return 'both'; }
                    if (found === 'name-unknown') { return 'maybe-both'; }
                    return 'failed';
                }
                if (found === 'guid') { return 'ok'; }
                if (found === 'new') { return 'ok-new-id'; }
                if (found === 'old') { return 'name-clash'; }
                if (found === 'name-unknown') { return 'name-unchecked'; }
                return 'ambiguous';
            }, function () {
                return 'ambiguous';
            });
        }).catch(function () { return 'ambiguous'; });
    }

    // The list this tab is showing, read from the sidebar's active item.
    // The site switches lists without a page load, so the ListID in the
    // URL can be out of date or missing.
    function activeList() {
        var active = document.querySelector('a.listmenu.active');
        if (active) {
            var nameEl = active.querySelector('.listdescription');
            var idEl = active.querySelector('.listid');
            return {
                name: nameEl ? nameEl.textContent.trim() : '',
                id: idEl ? idEl.textContent.trim() : ''
            };
        }
        var m = window.location.search.match(/[?&]ListID=(\d+)/);
        if (m) {
            var items = document.querySelectorAll('a.listmenu');
            for (var i = 0; i < items.length; i++) {
                var idEl2 = items[i].querySelector('.listid');
                if (idEl2 && idEl2.textContent.trim() === m[1]) {
                    var nameEl2 = items[i].querySelector('.listdescription');
                    return { name: nameEl2 ? nameEl2.textContent.trim() : '', id: m[1] };
                }
            }
        }
        if (typeof ListID !== 'undefined' && ListID) {
            return { name: '', id: String(ListID) };
        }
        return { name: '', id: '' };
    }

    // If a deleted or moved item is on the list open in this tab, remove
    // its row. The list is not redrawn: the site can still have the old
    // items and would put the row back.
    function removeLiveRow(entry) {
        if (!/^\d+$/.test(entry.id)) { return; }
        // The row is found by its hidden GUID, never by name. Rows in the
        // results panel are the caller's to remove.
        var scope = document.getElementById('sortable') || document;
        var rows = scope.querySelectorAll('tr');
        var live = null;
        for (var i = 0; i < rows.length; i++) {
            if (rows[i].closest('#oom-results')) { continue; }
            var guidEl = rows[i].querySelector('.itemguid');
            var guidVal = guidEl ? (guidEl.value !== undefined ? guidEl.value : guidEl.textContent) : '';
            if (guidVal && String(guidVal).trim() === entry.guid) { live = rows[i]; break; }
        }
        if (!live) { return; } // no row on this page carries that GUID
        live.remove();
        // Then do what the site does after its own delete: refresh the
        // sortable, save the order, re-bind Edit and update the totals.
        try {
            var jq = window.jQuery || window.$;
            if (jq && jq('#sortable tbody').length &&
                    typeof jq('#sortable tbody').sortable === 'function') {
                jq('#sortable tbody').sortable('refresh', { items: 'tr:not(.tabletop):not(.itemtemplate)' });
            }
        } catch (e) { /* sortable refresh is best-effort */ }
        try {
            if (window.ListEngine &&
                    typeof window.ListEngine.performDirtyCheck === 'function') {
                window.ListEngine.performDirtyCheck(false);
            }
        } catch (e) { /* ordinals post is best-effort */ }
        try {
            var jq = window.jQuery || window.$;
            if (jq && window.ListEngine &&
                    typeof window.ListEngine.bindListItemsEdit === 'function') {
                jq('#sortable tr:not(.tabletop,.shoppingedit, .listspacer, .category)').find('.cell-edit').off('click');
                window.ListEngine.bindListItemsEdit();
            }
        } catch (e) { /* Edit re-bind is best-effort */ }
        try {
            if (window.ShoppingEngine &&
                    typeof window.ShoppingEngine.updateShoppingListPrice === 'function') {
                window.ShoppingEngine.updateShoppingListPrice();
            }
        } catch (e) { /* totals refresh is best-effort */ }
    }

    // Style one row's actions cell: Go to List becomes a solid button in a
    // stack the other buttons join. None of them uses a site class, so the
    // site's button styles can't fight these.
    function styleActions(cell, link) {
        // Match the site's own button colour, read from the Search button
        // or its inner span.
        var teal = '#4db6ac';
        var searchBtn = document.querySelector('#oom-go');
        if (searchBtn) {
            var bg = getComputedStyle(searchBtn).backgroundColor;
            if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') { teal = bg; }
            else {
                var sbSpan = searchBtn.querySelector('span');
                if (sbSpan) {
                    bg = getComputedStyle(sbSpan).backgroundColor;
                    if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') { teal = bg; }
                }
            }
        }
        link.classList.remove('btn-default');
        link.style.cssText = 'display:block;float:none !important;clear:both !important;width:100px;box-sizing:border-box;padding:6px 12px;margin:0 0 10px;background-color:' + teal + ' !important;background-image:none !important;color:#ffffff !important;border:1px solid ' + teal + ' !important;border-radius:4px;text-align:center;text-decoration:none;cursor:pointer;font-size:14px;line-height:1.4;white-space:nowrap;';
        var linkSpan = link.querySelector('span');
        if (linkSpan) { linkSpan.style.display = 'inline'; }
        cell.style.whiteSpace = 'nowrap';
        cell.style.padding = '10px 8px';
        // A plain block wrapper and fixed-width buttons, so they stack evenly
        // whatever the site's layout does.
        cell.style.setProperty('display', 'table-cell', 'important');
        var wrap = document.createElement('span');
        wrap.style.cssText = 'display:block;';
        cell.insertBefore(wrap, link);
        wrap.appendChild(link);
        return { wrap: wrap, teal: teal };
    }

    // A short note under a row's buttons. The full reason is on hover.
    function addNote(wrap, text, why) {
        wrap.lastChild.style.marginBottom = '4px';
        var note = document.createElement('span');
        note.className = 'oom-note';
        note.style.cssText = 'display:block;width:100px;box-sizing:border-box;text-align:center;color:#888;font-size:12px;line-height:1.4;white-space:normal;cursor:help;';
        note.textContent = text;
        note.title = why;
        wrap.appendChild(note);
        return note;
    }

    function addCopiesNote(wrap, n) {
        return addNote(wrap, copiesText(n),
            'This name is on the list more than once. Move and Delete ask which copy.');
    }

    function copiesText(n, done) {
        return (n === 2 ? 'Listed twice' : 'Listed ' + n + ' times') + (done ? ', ' + (done >= n ? 'all' : done) + ' done' : '');
    }

    // Add the buttons to one result row. Its cells are: type, list, item,
    // View List link. onRemoved(row, entry, dest) runs after a confirmed
    // move or delete; dest is set for a move. Only shopping lists get Move
    // and Delete. A name that is on the list more than once (sameName > 1)
    // gets a note too.
    function addButtons(row, sameName, onRemoved) {
        var cells = row.querySelectorAll('td');
        if (cells.length < 4) { return; }
        var link = cells[3].querySelector('a[href]');
        if (!link) { return; }
        var linkSpan = link.querySelector('span');
        if (linkSpan) { linkSpan.textContent = 'Go to List'; }
        else { link.textContent = 'Go to List'; }
        // A <br> after the link would break up the stack of buttons.
        var brs = cells[3].querySelectorAll('br');
        for (var bi = 0; bi < brs.length; bi++) { brs[bi].remove(); }
        var list = parseListHref(link.getAttribute('href'));
        if (!list) { return; } // unrecognised list link — leave View List alone
        if (list.listType !== 'shopping') {
            addNote(styleActions(cells[3], link).wrap, 'View only', 'Move and Delete work on shopping lists only for now.');
            return;
        }
        var description = row._oomDesc || cells[2].textContent.trim();
        var listName = cells[1].textContent.trim();

        var stack = styleActions(cells[3], link);
        var wrap = stack.wrap;
        var teal = stack.teal;
        var btn = document.createElement('a');
        btn.href = 'javascript:void(0);';
        btn.className = 'oom-delete';
        btn.innerHTML = '<span>Delete</span>';
        btn.style.cssText = 'display:block;float:none !important;clear:both !important;width:100px;box-sizing:border-box;padding:6px 12px;background-color:#ffffff !important;background-image:none !important;color:#c0392b !important;border:1px solid #c0392b !important;border-radius:4px;text-align:center;text-decoration:none;cursor:pointer;font-size:14px;line-height:1.4;white-space:nowrap;';
        btn.addEventListener('click', function () {
            if (btn.dataset.busy || actionBusy) { return; }
            actionBusy = true;
            btn.dataset.busy = '1';
            btn.querySelector('span').textContent = 'Resolving…';
            // Look the item up first, then confirm exactly what was found.
            resolveRow(row, list, description, 'Delete')
                .then(function (entry) {
                    btn.querySelector('span').textContent = 'Delete';
                    return confirmDelete({
                        title: 'Delete \u201c' + description + '\u201d?',
                        keep: [],
                        del: [{ name: description, listName: listName, item: entry.item }],
                        // Set by Find duplicates once the other copies are gone.
                        warn: row._oomWarn || '',
                        go: 'Delete'
                    }).then(function (yes) {
                        if (!yes) {
                            delete btn.dataset.busy;
                            actionBusy = false;
                            return null;
                        }
                        btn.querySelector('span').textContent = 'Deleting…';
                        return recheck(entry, description).then(deleteAndVerify);
                    });
                })
                .then(function (entry) {
                    if (!entry) { return; }
                    actionBusy = false;
                    try { onRemoved(row, entry); } catch (e) { /* best-effort: the delete succeeded */ }
                })
                .catch(function (err) {
                    actionBusy = false;
                    delete btn.dataset.busy;
                    btn.querySelector('span').textContent = 'Delete';
                    if (err.cancelled) { return; }
                    window.alert('Could not delete "' + description + '": ' + err.message);
                });
        });
        var moveBtn = document.createElement('a');
        moveBtn.href = 'javascript:void(0);';
        moveBtn.className = 'oom-move';
        moveBtn.innerHTML = '<span>Move</span>';
        moveBtn.style.cssText = 'display:block;float:none !important;clear:both !important;width:100px;box-sizing:border-box;padding:6px 12px;margin:0 0 10px;background-color:#ffffff !important;background-image:none !important;color:' + teal + ' !important;border:1px solid ' + teal + ' !important;border-radius:4px;text-align:center;text-decoration:none;cursor:pointer;font-size:14px;line-height:1.4;white-space:nowrap;';
        moveBtn.addEventListener('click', function () {
            if (moveBtn.dataset.busy || actionBusy) { return; }
            moveBtn.dataset.busy = '1';
            moveBtn.querySelector('span').textContent = 'Resolving\u2026';
            function clearBusy() {
                delete moveBtn.dataset.busy;
                moveBtn.querySelector('span').textContent = 'Move';
            }
            // Settles when the dialog opens or the lookup fails.
            openMoveModal(list, description, listName, row, onRemoved).then(clearBusy, clearBusy);
        });
        asButton(btn);
        asButton(moveBtn);
        wrap.appendChild(moveBtn);
        wrap.appendChild(link);
        wrap.appendChild(btn);
        if (sameName > 1) { addCopiesNote(wrap, sameName); }
    }

    function styleResultTable(table, colWidths) {
        table.style.width = '100%';
        table.style.minWidth = '485px'; // room for the buttons; narrow screens scroll
        // Fixed layout, so the item name gets the room. The site gives
        // tables here a tall minimum height, which would leave a gap.
        table.style.tableLayout = 'fixed';
        table.style.setProperty('display', 'table', 'important');
        table.style.minHeight = '0';
        table.style.maxHeight = 'none';
        table.style.height = 'auto';
        var colgroup = document.createElement('colgroup');
        colWidths.forEach(function (w) {
            var col = document.createElement('col');
            col.style.width = w;
            colgroup.appendChild(col);
        });
        table.insertBefore(colgroup, table.firstChild);
    }

    // Add the buttons to every row of a results table. alive() says whether
    // these results are still on screen, so late reads can stop.
    function wireResultTable(table, onRemoved, alive) {
        styleResultTable(table, ['17%', '19%', '40%', '24%']); // Type, List, Item, actions
        var rows = Array.prototype.slice.call(table.querySelectorAll('tr'));
        var dataRows = rows.filter(function (row) {
            return row.querySelectorAll('td').length >= 4;
        });
        var groups = {};
        // Shorter headings, to match the shorter type names.
        var headRow = rows[0];
        if (headRow) {
            var headCells = headRow.querySelectorAll('th, td');
            if (headCells[0] && headCells[0].textContent.trim() === 'List Name') {
                headCells[0].textContent = 'List';
                headCells[0].style.whiteSpace = 'nowrap';
            }
            if (headCells[1] && headCells[1].textContent.trim() === 'List Type') {
                headCells[1].textContent = 'Type';
                headCells[1].style.whiteSpace = 'nowrap';
            }
            if (headCells[2] && headCells[2].textContent.trim() === 'Item Description') {
                headCells[2].textContent = 'Item';
                headCells[2].style.whiteSpace = 'nowrap';
            }
        }
        // Type first, then List. From here on cells[0] is the type, cells[1]
        // the list, cells[2] the item and cells[3] the buttons.
        if (headRow) {
            var hc = headRow.querySelectorAll('th, td');
            if (hc.length >= 2) { headRow.insertBefore(hc[1], hc[0]); }
        }
        dataRows.forEach(function (row) {
            var rc = row.querySelectorAll('td');
            if (rc.length >= 2) { row.insertBefore(rc[1], rc[0]); }
        });
        var typeMap = { 'Shopping List': 'Shopping', 'To-Do List': 'To-Do', 'Pantry': 'Pantry' };
        dataRows.forEach(function (row) {
            var cells = row.querySelectorAll('td');
            var link = cells[3].querySelector('a[href]');
            var list = link ? parseListHref(link.getAttribute('href')) : null;
            // Page text is already decoded: norm(), not normDecoded().
            var key = (list ? list.listID : '?') + '|' + norm(cells[2].textContent);
            var group = groups[key] = groups[key] || { count: 0, done: 0, name: norm(cells[2].textContent), list: list };
            group.count += 1;
            row._oomKey = key;
            row._oomListID = list ? list.listID : '';
            // Shorter type names leave more room for the item.
            var typeText = cells[0].textContent.trim();
            if (typeMap[typeText]) { cells[0].textContent = typeMap[typeText]; }
            cells[0].style.whiteSpace = 'nowrap';
            // Long list names wrap at word boundaries instead of forcing
            // the table wider.
            cells[1].style.overflowWrap = 'break-word';
            cells[1].style.wordBreak = 'normal';
            // Long item names stop after three lines, with the full text on
            // hover. The clamp needs a wrapper: on the cell itself it would
            // break the table.
            cells[2].title = cells[2].textContent.trim();
            var clamp = document.createElement('div');
            clamp.style.cssText = 'display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;word-break:normal;max-width:100%;';
            while (cells[2].firstChild) { clamp.appendChild(cells[2].firstChild); }
            cells[2].appendChild(clamp);
        });
        // Shopping lists that share a name get their ID added.
        var shoppingRows = dataRows.filter(function (row) {
            var list = groups[row._oomKey].list;
            return list && list.listType === 'shopping';
        });
        var labels = {};
        labelLists(shoppingRows.map(function (row) {
            return { id: row._oomListID, name: norm(row.querySelectorAll('td')[1].textContent) };
        }).concat(location.pathname.toLowerCase() === '/shoppinglist.aspx' ? sidebarLists() : []))
            .forEach(function (l) { if (l.label !== l.name) { labels[l.id] = l.label; } });
        shoppingRows.forEach(function (row) {
            if (labels[row._oomListID]) { row.querySelectorAll('td')[1].textContent = labels[row._oomListID]; }
        });
        function wireRow(row) {
            addButtons(row, groups[row._oomKey].count, function (gone, entry, dest) {
                if (dest) { showMoved(gone, dest); }
                onRemoved(gone, entry, dest);
                if (gone.parentNode) { return; } // results moved on without it
                var done = entry.item && isDone(entry.item);
                var group = groups[gone._oomKey];
                group.count -= 1;
                if (done && group.done > 0) { group.done -= 1; }
                paintGroup(gone._oomKey);
                if (dest) {
                    var key = dest.id + '|' + group.name;
                    if (done) { groups[key].done += 1; }
                    paintGroup(key);
                }
            });
        }
        dataRows.forEach(wireRow);

        // A moved item still matches the search, so its row stays, now
        // showing the new list, with buttons that act on it there.
        function showMoved(gone, dest) {
            var name = groups[gone._oomKey].name;
            var href = '/shoppinglist.aspx?ListID=' + dest.id;
            var key = dest.id + '|' + name;
            var group = groups[key] = groups[key] || { count: 0, done: 0, name: name, list: parseListHref(href) };
            group.count += 1;
            var row = gone.cloneNode(true);
            row._oomKey = key;
            row._oomListID = String(dest.id);
            row.cells[1].textContent = dest.name;
            row.cells[3].innerHTML = '<a href="' + escapeHtml(href) + '"><span>Go to List</span></a>';
            wireRow(row);
            tint(row);
            var focused = gone.contains(document.activeElement);
            gone.parentNode.replaceChild(row, gone);
            dataRows.push(row);
            if (focused) { row.querySelector('.oom-move').focus(); }
        }

        // Show what is known about one name on one list: crossed out when
        // every copy is done. The search page doesn't say which row is which
        // copy, so a part-done pair is described in the note instead.
        function paintGroup(key) {
            var group = groups[key];
            dataRows.forEach(function (row) {
                if (row._oomKey !== key || !row.parentNode) { return; }
                strike(row.querySelectorAll('td')[2].firstChild, group.done > 0 && group.done >= group.count);
                if (!group.list || group.list.listType !== 'shopping') { return; }
                var note = row.querySelector('.oom-note');
                if (group.count > 1) {
                    if (!note) { note = addCopiesNote(row.querySelector('.oom-delete').parentNode, group.count); }
                    note.textContent = copiesText(group.count, group.done);
                } else if (note) { note.remove(); }
            });
        }

        // The search page doesn't say what is checked off, so read each
        // shopping list in the results and cross out afterwards. Best
        // effort: a list that can't be read just stays plain.
        var toRead = {};
        Object.keys(groups).forEach(function (key) {
            var list = groups[key].list;
            if (list && list.listType === 'shopping') { toRead[list.listID] = list; }
        });
        readLists(Object.keys(toRead).map(function (id) { return toRead[id]; }), alive || function () { return true; }, function (list, items) {
            if (!items) { return; }
            Object.keys(groups).forEach(function (key) {
                var group = groups[key];
                if (!group.list || group.list.listID !== list.listID) { return; }
                var copies = items.filter(function (item) { return normDecoded(itemDescription(item)) === group.name; });
                // A different number of copies than rows: don't guess.
                if (copies.length !== group.count) { return; }
                group.done = copies.filter(function (item) { return isDone(item); }).length;
                paintGroup(key);
            });
        }).catch(function (err) {
            if (window.console) { console.info('[OOM] Could not read what is checked off:', err && err.message); }
        });

        // Sort by list name; rows from the same list keep their order.
        if (dataRows.length > 1) {
            var parent = dataRows[0].parentNode;
            dataRows.sort(function (a, b) {
                var la = a.cells[1].textContent.trim().toLowerCase();
                var lb = b.cells[1].textContent.trim().toLowerCase();
                if (la < lb) { return -1; }
                if (la > lb) { return 1; }
                return 0;
            });
            dataRows.forEach(function (row) { parent.appendChild(row); });
        }
        // Tint the rows from the list being viewed. Matched by ID, or by name
        // only if the ID is unknown.
        function tint(row) {
            var active = activeList();
            var isActive = (active.id && row._oomListID)
                ? String(row._oomListID) === String(active.id)
                : (active.name && row.cells[1].textContent.trim() === active.name);
            row.style.backgroundColor = isActive ? '#f4fbfa' : '';
            row.cells[0].style.borderLeft = isActive ? '3px solid #4db6ac' : '';
        }
        dataRows.forEach(tint);
    }

    // ---------- the ListSearch.aspx page itself ----------

    function enhanceSearchPage() {
        var table = document.querySelector('table.table-default.summary-table');
        if (!table) { return; }
        // Another copy of this script is already running here.
        if (document.getElementById('oom-search-bar') || document.querySelector('.oom-delete')) { return; }
        var bar = document.createElement('div');
        bar.id = 'oom-search-bar';
        bar.style.cssText = 'clear:both;margin:0 0 8px;';
        bar.innerHTML = '<a id="oom-dupes-link" href="/shoppinglist.aspx#find-duplicates" title="Opens your shopping lists and looks for names listed more than once" style="color:#2b8a80;text-decoration:underline;font-size:13px;">Find duplicates</a>';
        table.parentNode.insertBefore(bar, table);
        var scroller = document.createElement('div');
        scroller.style.cssText = 'max-width:100%;overflow-x:auto;clear:both;';
        table.parentNode.insertBefore(scroller, table);
        scroller.appendChild(table);
        wireResultTable(table, function (row, entry, dest) {
            if (!dest) { row.remove(); }
            removeLiveRow(entry);
        });
    }

    // ---------- list pages: inline search + delete on the results ----------

    var searchSeq = 0;

    // Find duplicates: hide rows that are down to one copy. Kept until the
    // page is reloaded.
    var hideFinished = false;

    function enhanceListPage() {
        var header = document.querySelector('div.list-header');
        if (!header) { return; }
        if (document.getElementById('oom-inline-search')) { return; } // already injected

        // ---- The search box, on its own row above the list header ----
        var box = document.createElement('div');
        box.id = 'oom-inline-search';
        box.style.cssText = 'display:flex;width:100%;box-sizing:border-box;gap:8px;align-items:center;clear:both;margin:0 0 12px;';
        box.innerHTML =
            '<input type="text" id="oom-q" class="textbox" placeholder="Search all lists…" ' +
            'style="flex:1 1 auto;min-width:0;padding:4px 6px;" autocomplete="off"> ' +
            '<a id="oom-go" class="btn-default" href="javascript:void(0);"><span>Search</span></a> ' +
            '<a id="oom-clear" class="btn-default" href="javascript:void(0);" style="display:none;"><span>Clear</span></a>';
        header.parentNode.insertBefore(box, header);
        // Find duplicates reads the shopping lists named in the sidebar, so
        // it is offered on the shopping list page only.
        var dupesBtn = null;
        if (location.pathname.toLowerCase() === '/shoppinglist.aspx') {
            var tools = document.createElement('div');
            tools.id = 'oom-tools';
            tools.style.cssText = 'display:flex;width:100%;box-sizing:border-box;clear:both;margin:-4px 0 12px;';
            tools.innerHTML = '<button type="button" id="oom-dupes" title="Find names that are on your shopping lists more than once" style="padding:4px 10px;background:#fff;border:1px solid #4db6ac;border-radius:4px;color:#2b8a80;font-size:13px;line-height:1.4;cursor:pointer;">Find duplicates</button>';
            header.parentNode.insertBefore(tools, header);
            dupesBtn = tools.querySelector('#oom-dupes');
        }

        // ---- Results panel, tucked under the header ----
        // Anything too wide scrolls inside the panel instead of covering the
        // sidebar.
        var panel = document.createElement('div');
        panel.id = 'oom-results';
        panel.style.cssText = 'margin:10px 0;max-width:100%;overflow-x:auto;box-sizing:border-box;';
        panel.style.display = 'none';
        header.parentNode.insertBefore(panel, header.nextSibling);
        var input = box.querySelector('#oom-q');
        var goBtn = box.querySelector('#oom-go');
        var clearBtn = box.querySelector('#oom-clear');

        // Shown in the results heading, to say which list is open.
        function currentListName() {
            return activeList().name;
        }

        function updateHeading(run) {
            if (run.headingEl) {
                var on = currentListName();
                run.headingEl.innerHTML = '<strong>' + run.count + ' match' +
                    (run.count === 1 ? '' : 'es') + ' for &ldquo;' +
                    escapeHtml(run.q) + '&rdquo;</strong> (all lists)' +
                    (on ? ' &mdash; you are on ' + escapeHtml(on) : '');
            }
        }

        function runSearch() {
            var q = input.value.trim();
            if (!q) { return; }
            var seq = ++searchSeq; // this search owns the panel from here on
            panel.dataset.searchRun = String(seq);
            var run = { seq: seq, q: q, count: 0, headingEl: null };
            panel.style.display = 'block';
            panel.innerHTML = '<p>Searching for &ldquo;' + escapeHtml(q) + '&rdquo;…</p>';
            clearBtn.style.display = '';
            // A redirect only counts as signed out when it lands somewhere
            // other than the search page itself.
            fetchText('/ListSearch.aspx?q=' + encodeURIComponent(q), { credentials: 'same-origin' })
                .then(function (res) {
                    var r = res.r;
                    if (r.redirected) {
                        var landed = '';
                        try { landed = new URL(r.url).pathname.toLowerCase(); } catch (e) { landed = ''; }
                        if (landed !== '/listsearch.aspx') {
                            throw new Error('the site sent us to a sign-in page');
                        }
                    }
                    if (!r.ok) { throw new Error('Search returned HTTP ' + r.status); }
                    return res.text;
                })
                .then(function (html) {
                    if (seq !== searchSeq) { return; } // superseded — a newer search owns the panel
                    var doc = new DOMParser().parseFromString(html, 'text/html');
                    var table = doc.querySelector('table.table-default.summary-table');
                    if (!table) {
                        panel.innerHTML = '<p>Search page came back without a results table.</p>';
                        return;
                    }
                    var rows = table.querySelectorAll('tr');
                    // First row is the header (List Name | List Type | Item Description | "")
                    if (rows.length <= 1) {
                        panel.innerHTML = '<p>No matches for &ldquo;' + escapeHtml(q) +
                            '&rdquo; in any list.</p>';
                        return;
                    }
                    run.count = Array.prototype.filter.call(rows, function (r) {
                        return r.querySelectorAll('td').length >= 4;
                    }).length;
                    run.headingEl = document.createElement('p');
                    panel.innerHTML = '';
                    updateHeading(run);
                    panel.appendChild(run.headingEl);
                    // Reuse the site's own table classes so results look native.
                    var clone = table.cloneNode(true);
                    wireResultTable(clone, function (row, entry, dest) {
                        // The open list is updated even if a newer search has
                        // taken over the panel, and a failure there must not
                        // stop the result row from going.
                        try { removeLiveRow(entry); } catch (e) { /* best-effort */ }
                        // A moved item still matches, so its row and the count stay.
                        if (dest || panel.dataset.searchRun !== String(seq)) { return; }
                        row.remove();
                        run.count -= 1;
                        updateHeading(run);
                    }, function () { return seq === searchSeq; });
                    panel.appendChild(clone);
                })
                .catch(function (err) {
                    if (seq !== searchSeq) { return; } // superseded
                    var why = String(err.message).replace(/\.$/, '');
                    var hint = /sign-in/.test(why) ? ' — reload the page and sign in again.' :
                        (err.timedOut ? ' — try the search again in a moment.' :
                            '. The site may have logged you out — try reloading the page.');
                    panel.innerHTML = '<p>Search failed: ' + escapeHtml(why) + hint + '</p>';
                });
        }

        function closeResults() {
            searchSeq++; // invalidates any in-flight search
            panel.dataset.searchRun = String(searchSeq);
            panel.style.display = 'none';
            panel.innerHTML = '';
            input.value = '';
            clearBtn.style.display = 'none';
        }

        function clearResults() {
            closeResults();
            input.focus();
        }

        // Switching lists in the sidebar closes the results, so the list just
        // picked is in view. The site switches by moving the "active" class,
        // with no page load.
        function activeMenuId() {
            var el = document.querySelector('a.listmenu.active .listid');
            return el ? el.textContent.trim() : '';
        }
        var menu = document.querySelector('.lists-wrapper');
        var shownList = activeMenuId();
        if (menu) {
            new MutationObserver(function () {
                var now = activeMenuId();
                if (!now || now === shownList) { return; }
                var first = !shownList; // the page is still picking its first list
                shownList = now;
                if (first) { return; }
                if (panel.style.display !== 'none') { closeResults(); }
            }).observe(menu, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
        }

        // ---- Find duplicates: names on the shopping lists more than once ----
        // Reads only. Each copy found gets the usual Move, Go to List and
        // Delete, aimed at that exact copy by its GUID.
        function findDuplicates() {
            var seq = ++searchSeq;
            function alive() { return seq === searchSeq; }
            panel.dataset.searchRun = String(seq);
            input.value = '';
            clearBtn.style.display = '';
            panel.style.display = 'block';
            var lists = labelLists(sidebarLists()).map(function (l) {
                return { listID: l.id, listHref: '/shoppinglist.aspx?ListID=' + l.id, name: l.label };
            });
            if (!lists.length) { panel.innerHTML = '<p>Could not find your shopping lists on this page.</p>'; return; }
            var read = 0;
            var failed = [];
            var groups = {};
            function progress() {
                panel.innerHTML = '<p role="status">Looking for duplicates\u2026 ' + read + ' of ' + lists.length + ' lists read.</p>';
            }
            progress();
            readLists(lists, alive, function (list, items) {
                read += 1;
                progress();
                if (!items) { failed.push(list.name); return; }
                var guids = {};
                items.forEach(function (item) {
                    var name = normDecoded(itemDescription(item));
                    var guid = itemGuid(item);
                    if (!name || (guid && guids[guid])) { return; }
                    guids[guid] = true;
                    var key = '=' + nameKey(name);
                    (groups[key] = groups[key] || []).push({ item: item, name: name, guid: guid, list: list });
                });
            }).then(function () {
                if (!alive()) { return; }
                showDuplicates(seq, groups, lists.length - failed.length, failed);
            }).catch(function (err) {
                if (!alive()) { return; }
                panel.innerHTML = '<p>Could not look for duplicates: ' + escapeHtml(err.message) + '</p>';
            });
        }

        function showDuplicates(seq, groups, readCount, failed) {
            var keys = Object.keys(groups).filter(function (k) { return groups[k].length > 1; })
                .sort(function (a, b) { return a.localeCompare(b); });
            var missed = failed.length ? '<p style="color:#b71c1c;">Could not read ' + escapeHtml(failed.join(', ')) +
                ', so duplicates there are missing. Try again in a moment, or reload the page if you were signed out.</p>' : '';
            var across = ' across ' + readCount + ' shopping list' + (readCount === 1 ? '' : 's');
            var left = keys.length;
            panel.innerHTML = '<p id="oom-dupes-heading"></p>' + missed;
            function heading() {
                panel.querySelector('#oom-dupes-heading').innerHTML = !readCount ? '<strong>Could not read your shopping lists</strong>' : '<strong>' +
                    (left ? left + ' name' + (left === 1 ? '' : 's') + ' listed more than once' : 'No duplicates') + '</strong>' + across;
            }
            heading();
            // Rows down to one copy ("uniques" on the page) stay until they are
            // hidden; after that, new ones hide too. One switch, shown on each
            // such row and in the line at the top.
            var topToggle = document.createElement('p');
            panel.appendChild(topToggle);
            function finishedLink(text) {
                var a = document.createElement('a');
                a.href = 'javascript:void(0);';
                a.className = 'oom-finished-toggle';
                a.style.cssText = 'color:#2b8a80;text-decoration:underline;cursor:pointer;font-size:12px;';
                a.textContent = text;
                asButton(a);
                a.addEventListener('click', function () { hideFinished = !hideFinished; paintFinished(); });
                return a;
            }
            function paintFinished() {
                var done = panel.querySelectorAll('tr[data-oom-finished]');
                Array.prototype.forEach.call(done, function (row) { row.style.display = hideFinished ? 'none' : ''; });
                topToggle.innerHTML = '';
                topToggle.style.display = done.length ? '' : 'none';
                if (done.length) { topToggle.appendChild(finishedLink((hideFinished ? 'Show' : 'Hide') + ' uniques (' + done.length + ')')); }
            }
            paintFinished();
            function markFinished(row) {
                row.dataset.oomFinished = '1';
                var keep = row.querySelector('.oom-keep');
                if (keep) { keep.remove(); }
                var wrap = row.querySelector('.oom-delete').parentNode;
                if (failed.length) {
                    addNote(wrap, 'Only copy found', 'Some lists could not be read, so there may be another copy.');
                    row._oomWarn = 'This is the only copy the script found, but it could not read ' + failed.join(', ') +
                        '. Unless there is a copy there, this removes the item from your shopping lists completely.';
                } else {
                    addNote(wrap, 'Only copy left', 'This is the last one. Deleting it removes the item from your shopping lists completely.');
                    row._oomWarn = 'This is the only copy left. You\u2019ve already deleted the others, ' +
                        'so this removes it from your shopping lists completely.';
                }
                var hide = finishedLink('Hide uniques');
                hide.style.display = 'block';
                hide.style.width = '100px';
                hide.style.textAlign = 'center';
                wrap.appendChild(hide);
                // Nothing left to do here, so the buttons step back until
                // the row is pointed at or tabbed into.
                function fade(on) {
                    Array.prototype.forEach.call(wrap.querySelectorAll('.oom-move, .oom-delete'), function (b) { b.style.opacity = on ? '0.45' : ''; });
                }
                fade(true);
                row.addEventListener('mouseenter', function () { fade(false); });
                row.addEventListener('mouseleave', function () { fade(true); });
                row.addEventListener('focusin', function () { fade(false); });
                row.addEventListener('focusout', function () { fade(true); });
                paintFinished();
            }
            // Take a deleted copy's row out of its group.
            function dropRow(row, group) {
                var at = group.indexOf(row);
                if (at === -1) { return; }
                row.remove();
                group.splice(at, 1);
                if (group.length === 1) {
                    left -= 1;
                    heading();
                    markFinished(group[0]);
                }
                divide(group);
                paintFinished();
            }
            // Look up one row's exact copy, fresh. A copy that was just
            // moved may have a new GUID: accept the one entry on its list
            // that no other row accounts for, and never guess.
            function exactEntry(row, group, verb) {
                if (row._oomGuid) { return resolveEntry(row._oomList, row._oomDesc, verb, row._oomGuid); }
                var token = getCsrfToken(document);
                return (token ? Promise.resolve(token) : fetchListToken(row._oomList.listHref)).then(function (tok) {
                    if (!tok) { throw new Error('Could not find the page security token — reload the page and try again.'); }
                    return getItems(row._oomList.listID, 'shopping', tok);
                }).then(function (items) {
                    var known = group.map(function (other) { return other._oomGuid; });
                    var seen = {};
                    var fresh = items.filter(function (item) {
                        var g = itemGuid(item);
                        if (seen[g] || known.indexOf(g) !== -1 || normDecoded(itemDescription(item)) !== norm(row._oomDesc)) { return false; }
                        seen[g] = true;
                        return true;
                    });
                    if (fresh.length !== 1 || !itemGuid(fresh[0])) {
                        throw new Error('A copy was moved and can\'t be matched for certain. Click Find duplicates again first.');
                    }
                    return resolveEntry(row._oomList, row._oomDesc, verb, itemGuid(fresh[0]));
                }).then(function (entry) {
                    row._oomGuid = entry.guid; // known from here on
                    return entry;
                });
            }
            // Keep one copy and delete the rest, one at a time, each
            // checked before the next. Everything, the kept copy included,
            // is looked up first; if anything is off, nothing is deleted.
            function keepOnly(row, group, btn) {
                if (actionBusy) { return; }
                actionBusy = true;
                var label = btn.querySelector('span');
                label.textContent = 'Checking\u2026';
                var others = group.filter(function (other) { return other !== row; });
                var deleted = 0;
                var started = false;
                exactEntry(row, group, 'Keep').then(function (kept) {
                    var entries = [];
                    return others.reduce(function (chain, other) {
                        return chain.then(function () { return exactEntry(other, group, 'Keep'); }).then(function (entry) { entries.push(entry); });
                    }, Promise.resolve()).then(function () {
                        var guids = {};
                        var ids = {};
                        [kept].concat(entries).forEach(function (entry) { guids[entry.guid] = true; ids[entry.id] = true; });
                        if (Object.keys(guids).length !== group.length) {
                            throw new Error('Two rows point at the same copy. Click Find duplicates again first.');
                        }
                        if (Object.keys(ids).length !== group.length) {
                            throw new Error('Some of these copies share an ID, so the script can\'t tell them apart. Delete them on the lists themselves.');
                        }
                        var copyOf = function (from, entry) { return { name: from._oomDesc, listName: from._oomList.name, item: entry.item }; };
                        var notDone = entries.filter(function (entry) { return !isDone(entry.item); }).length;
                        label.textContent = 'Keep this';
                        return confirmDelete({
                            title: 'Keep one copy and delete the other' + (entries.length === 1 ? '' : ' ' + entries.length) + '?',
                            keep: [copyOf(row, kept)],
                            del: entries.map(function (entry, i) { return copyOf(others[i], entry); }),
                            warn: isDone(kept.item) && notDone ? 'The copy you\u2019re keeping is checked off, but ' +
                                (entries.length === 1 ? 'the one you\u2019re deleting isn\u2019t.' : notDone + ' of the copies you\u2019re deleting ' + (notDone === 1 ? 'isn\u2019t.' : 'aren\u2019t.')) +
                                ' If you still need it, cancel and keep that one.' : '',
                            go: entries.length === 1 ? 'Delete 1 copy' : 'Delete ' + entries.length + ' copies'
                        }).then(function (yes) {
                            if (!yes) { return; }
                            // Every copy again, the kept one first: if it went
                            // while the box was open, deleting the rest would
                            // lose the item.
                            label.textContent = 'Checking\u2026';
                            return [kept].concat(entries).reduce(function (chain, entry, i) {
                                return chain.then(function () { return recheck(entry, (i ? others[i - 1] : row)._oomDesc); });
                            }, Promise.resolve()).then(function () {
                                started = true;
                                label.textContent = 'Deleting\u2026';
                                return entries.reduce(function (chain, entry, i) {
                                    return chain.then(function () { return deleteAndVerify(entry); }).then(function () {
                                        deleted += 1;
                                        try { removeLiveRow(entry); } catch (e) { /* best-effort */ }
                                        if (panel.dataset.searchRun === String(seq)) { dropRow(others[i], group); }
                                    });
                                }, Promise.resolve()).then(function () {
                                    showToast('Kept "' + row._oomDesc + '" on ' + row._oomList.name + '. Deleted ' + deleted + ' other cop' + (deleted === 1 ? 'y' : 'ies') + '.');
                                });
                            });
                        });
                    });
                }).catch(function (err) {
                    window.alert((started ? 'Stopped after deleting ' + deleted + ' of ' + others.length + ' copies of "' + row._oomDesc + '". The copy you kept was not touched.\n\n'
                        : 'Nothing was deleted. ') + err.message);
                }).then(function () {
                    actionBusy = false;
                    label.textContent = 'Keep this';
                });
            }
            if (!keys.length) { return; }
            var table = document.createElement('table');
            table.className = 'table-default summary-table';
            table.innerHTML = '<tbody><tr><th><strong>Item</strong></th><th><strong>List</strong></th><th><strong>Added</strong></th><th></th></tr></tbody>';
            styleResultTable(table, ['32%', '18%', '26%', '24%']);
            var body = table.querySelector('tbody');

            // copy: { item, name, guid, list }. After a move the item may
            // have a new GUID, so guid is '' and the script looks it up
            // again (asking, if that list has several).
            function makeRow(copy, group) {
                var row = document.createElement('tr');
                row.innerHTML = '<td><span style="overflow-wrap:anywhere;">' + escapeHtml(copy.name) + '</span></td>' +
                    '<td style="overflow-wrap:break-word;"><a href="' + escapeHtml(copy.list.listHref) + '" title="Go to List" style="color:#2b8a80;text-decoration:underline;">' + escapeHtml(copy.list.name) + '</a></td><td></td>' +
                    '<td><a href="' + escapeHtml(copy.list.listHref) + '"><span>Go to List</span></a></td>';
                strike(row.cells[0].firstChild, isDone(copy.item));
                var when = itemAdded(copy.item);
                var extras = itemExtras(copy.item);
                row.cells[2].innerHTML = escapeHtml(when ? friendlyDate(when).replace(/ at .*/, '') : 'Unknown') +
                    (extras.length ? '<span style="display:block;color:#666;font-size:12px;overflow-wrap:anywhere;">' + escapeHtml(decodeEntities(extras.join(' \u00b7 '))) + '</span>' : '');
                if (when) { row.cells[2].title = friendlyDate(when); }
                row._oomDesc = copy.name;
                row._oomGuid = copy.guid;
                row._oomList = { listID: copy.list.listID, listHref: copy.list.listHref, listType: 'shopping', name: copy.list.name };
                row._oomResolve = function (verb) { return exactEntry(row, group, verb); };
                addButtons(row, 1, function (gone, entry, dest) {
                    try { removeLiveRow(entry); } catch (e) { /* best-effort */ }
                    if (panel.dataset.searchRun !== String(seq)) { return; }
                    var at = group.indexOf(gone);
                    if (dest) {
                        // Moved: still a duplicate, now on another list.
                        var moved = makeRow({ item: copy.item, name: copy.name, guid: '',
                            list: { listID: dest.id, listHref: '/shoppinglist.aspx?ListID=' + dest.id, name: dest.name } }, group);
                        gone.parentNode.replaceChild(moved, gone);
                        group[at] = moved;
                        divide(group);
                        if (group.length === 1) { markFinished(moved); }
                    } else {
                        dropRow(gone, group);
                    }
                });
                // Keep this takes Go to List's place and look, at the top;
                // the list's name is the link here, so rows stay short.
                var goLink = row.cells[3].querySelector('a[href*="ListID="]');
                var keepBtn = document.createElement('a');
                keepBtn.href = 'javascript:void(0);';
                keepBtn.className = 'oom-keep';
                keepBtn.title = 'Keep this copy and delete the others';
                keepBtn.innerHTML = '<span>Keep this</span>';
                keepBtn.style.cssText = goLink.style.cssText;
                asButton(keepBtn);
                keepBtn.addEventListener('click', function () { keepOnly(row, group, keepBtn); });
                goLink.parentNode.insertBefore(keepBtn, goLink.parentNode.firstChild);
                goLink.remove();
                return row;
            }
            // A heavier line above each name keeps its copies together.
            function divide(group) {
                group.forEach(function (row, i) {
                    Array.prototype.forEach.call(row.cells, function (cell) {
                        cell.style.setProperty('border-top', i === 0 ? '2px solid #b7c9c7' : '0', 'important');
                    });
                });
            }
            keys.forEach(function (key) {
                var group = [];
                groups[key].sort(function (a, b) {
                    return a.list.name.localeCompare(b.list.name) || (itemAdded(a.item) < itemAdded(b.item) ? 1 : -1);
                }).forEach(function (copy) {
                    var row = makeRow(copy, group);
                    group.push(row);
                    body.appendChild(row);
                });
                divide(group);
            });
            panel.appendChild(table);
        }

        if (dupesBtn) {
            dupesBtn.addEventListener('click', findDuplicates);
            // Arrived from the link on List Search: start right away, once.
            if (location.hash === '#find-duplicates') {
                window.history.replaceState(null, '', location.pathname + location.search);
                // Give a slow sidebar up to ten seconds to appear.
                var arrived = searchSeq;
                var tries = 50;
                (function start() {
                    if (searchSeq !== arrived) { return; } // something else was clicked
                    if (sidebarLists().length || tries-- <= 0) { findDuplicates(); return; }
                    window.setTimeout(start, 200);
                })();
            }
        }

        // The site's checkbox marks an item done, which its look doesn't
        // say. Rows are redrawn by the site, so set the tip on hover.
        document.addEventListener('mouseover', function (e) {
            var check = e.target && e.target.closest ? e.target.closest('#sortable .ico-check') : null;
            if (!check) { return; }
            var row = check.closest('tr');
            check.title = row && row.classList.contains('checked') ? 'Mark as not done' : 'Mark as done';
        });

        goBtn.addEventListener('click', runSearch);
        clearBtn.addEventListener('click', clearResults);
        input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); runSearch(); }
            if (e.key === 'Escape') { clearResults(); }
        });
    }

    if (location.pathname.toLowerCase().indexOf('listsearch.aspx') !== -1) {
        enhanceSearchPage();
    } else {
        enhanceListPage();
    }
})();
