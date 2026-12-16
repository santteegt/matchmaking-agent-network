// The one client script of the web page (feature 002 plan, "Client script"). No inline
// handlers: the pages run under a CSP with script-src 'self'. Everything here is progressive
// enhancement: without it, copy buttons do nothing, every tab panel shows in order, and the action
// panels are plain <details> elements.
(function () {
  'use strict';

  // Selected tab per tablist id, and open panel per action bar id, kept across htmx swaps.
  var selectedTabs = {};
  var openPanels = {};

  function closest(el, selector) {
    return el && el.closest ? el.closest(selector) : null;
  }

  // ---- Copy buttons ----------------------------------------------------------------------
  function copy(button) {
    var source = document.getElementById(button.getAttribute('data-copy-target'));
    if (!source || !navigator.clipboard) return;
    var text = source.tagName === 'TEXTAREA' ? source.value : source.textContent;
    navigator.clipboard.writeText(text.trim()).then(
      function () {
        button.textContent = 'Copied';
      },
      function () {
        button.textContent = 'Select and copy manually';
      },
    );
  }

  // ---- Tabs ------------------------------------------------------------------------------
  function selectTab(tablist, id) {
    var tabs = tablist.querySelectorAll('[role="tab"]');
    var found = false;
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute('data-tab') === id;
      if (on) found = true;
      tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
      tabs[i].setAttribute('tabindex', on ? '0' : '-1');
    }
    if (!found) return false;
    var root = closest(tablist, '[data-tabs-root]') || tablist.parentNode;
    var panels = root.querySelectorAll('[data-tab-panel]');
    for (var j = 0; j < panels.length; j++) {
      panels[j].hidden = panels[j].getAttribute('data-tab-panel') !== id;
    }
    tablist.setAttribute('data-tab', id);
    if (tablist.id) selectedTabs[tablist.id] = id;
    return true;
  }

  function initTablist(tablist) {
    var wanted =
      (tablist.id && selectedTabs[tablist.id]) ||
      tablist.getAttribute('data-tab') ||
      (tablist.querySelector('[role="tab"]') || {}).getAttribute('data-tab');
    if (wanted) selectTab(tablist, wanted);
  }

  // ---- Action panels ---------------------------------------------------------------------
  function openPanel(id, scroll) {
    var panel = document.getElementById(id);
    if (!panel) return;
    var bar = closest(panel, '[data-panels]');
    if (bar) {
      var siblings = bar.querySelectorAll('details.panel');
      for (var i = 0; i < siblings.length; i++) {
        if (siblings[i] !== panel && siblings[i].getAttribute('data-panel-exclusive') === 'true')
          siblings[i].open = false;
      }
      if (bar.id) openPanels[bar.id] = id;
    }
    panel.open = true;
    if (scroll) {
      panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      var first = panel.querySelector('input:not([type=hidden]), textarea, select, button');
      if (first) first.focus({ preventScroll: true });
    }
  }

  // After a swap the server's own `open` attributes win: a refused form comes back open, a
  // successful post comes back closed. The memory only serves panels whose container survived.
  function initPanels(root) {
    var bars = root.querySelectorAll('[data-panels]');
    for (var i = 0; i < bars.length; i++) {
      if (bars[i].querySelector('details.panel[open]')) {
        openPanels[bars[i].id] = bars[i].querySelector('details.panel[open]').id;
      } else if (bars[i].id) {
        openPanels[bars[i].id] = '';
      }
    }
  }

  // ---- Current navigation link -----------------------------------------------------------
  function markCurrent() {
    var links = document.querySelectorAll('.shell-nav .nav-group a[href]');
    var path = location.pathname.replace(/\/+$/, '');
    var best = null;
    for (var i = 0; i < links.length; i++) {
      var href = links[i].getAttribute('href').replace(/\/+$/, '');
      if (path === href || path.indexOf(href + '/') === 0) {
        if (!best || href.length > best.getAttribute('href').replace(/\/+$/, '').length) best = links[i];
      }
    }
    for (var j = 0; j < links.length; j++) {
      if (links[j] === best) links[j].setAttribute('aria-current', 'page');
      else if (!links[j].hasAttribute('data-current')) links[j].removeAttribute('aria-current');
    }
  }

  function init(root) {
    var lists = root.querySelectorAll('[role="tablist"]');
    for (var i = 0; i < lists.length; i++) initTablist(lists[i]);
    initPanels(root);
  }

  document.addEventListener('click', function (event) {
    var target = event.target;
    var copyButton = closest(target, '[data-copy-target]');
    if (copyButton) return copy(copyButton);
    var tab = closest(target, '[role="tab"][data-tab]');
    if (tab) {
      event.preventDefault();
      return selectTab(closest(tab, '[role="tablist"]'), tab.getAttribute('data-tab'));
    }
    var opener = closest(target, '[data-panel-open]');
    if (opener) {
      event.preventDefault();
      return openPanel(opener.getAttribute('data-panel-open'), true);
    }
    var summary = closest(target, 'details.panel > summary');
    if (summary) {
      var details = summary.parentNode;
      var bar = closest(details, '[data-panels]');
      if (bar && bar.id) openPanels[bar.id] = details.open ? '' : details.id;
    }
  });

  document.addEventListener('keydown', function (event) {
    var tab = closest(event.target, '[role="tab"][data-tab]');
    if (!tab || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return;
    var list = closest(tab, '[role="tablist"]');
    var tabs = Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
    var index = tabs.indexOf(tab);
    var next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    selectTab(list, next.getAttribute('data-tab'));
    next.focus();
    event.preventDefault();
  });

  document.addEventListener('htmx:afterSwap', function (event) {
    init(event.target && event.target.querySelectorAll ? event.target : document);
    if (event.target && event.target.parentNode && event.target.parentNode.querySelectorAll) {
      init(event.target.parentNode);
    }
  });
  document.addEventListener('htmx:afterSettle', function () {
    init(document);
  });

  // ---- Theme switcher (Light / Dark / System) ----------------------------------------------
  function currentTheme() {
    var t = document.documentElement.getAttribute('data-theme');
    return t === 'light' || t === 'dark' ? t : 'system';
  }
  function markTheme() {
    var choice = currentTheme();
    var buttons = document.querySelectorAll('[data-theme-choice]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute(
        'aria-pressed',
        buttons[i].getAttribute('data-theme-choice') === choice ? 'true' : 'false',
      );
    }
  }
  function setTheme(choice) {
    if (choice === 'light' || choice === 'dark') {
      document.documentElement.setAttribute('data-theme', choice);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    try {
      if (choice === 'system') localStorage.removeItem('mm-theme');
      else localStorage.setItem('mm-theme', choice);
    } catch (e) {
      /* storage blocked: the choice lasts for this page only */
    }
    markTheme();
  }
  document.addEventListener('click', function (event) {
    var b = closest(event.target, '[data-theme-choice]');
    if (b) setTheme(b.getAttribute('data-theme-choice'));
  });

  document.addEventListener('DOMContentLoaded', function () {
    markCurrent();
    markTheme();
    init(document);
  });
})();
