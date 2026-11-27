/* Rota Clara — runtime autônomo para arquivos .dc.html (fora do Claude).
   Lê o modelo dentro de <x-dc>, a classe Component do <script type="text/x-dc">
   e renderiza com React 18 (arquivos locais react*.js). */
(function () {
  'use strict';
  var R = window.React, RD = window.ReactDOM;
  var h = R.createElement;

  // ---------- holes {{ path }} ----------
  var HOLE = /\{\{\s*([^}]*?)\s*\}\}/g;
  var WHOLE = /^\s*\{\{\s*([^}]*?)\s*\}\}\s*$/;
  function lookup(path, scope) {
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    if (/^(['"]).*\1$/.test(path)) return path.slice(1, -1);
    var parts = path.split('.'), v;
    for (var i = scope.length - 1; i >= 0; i--) {
      if (scope[i] && Object.prototype.hasOwnProperty.call(scope[i], parts[0])) { v = scope[i][parts[0]]; break; }
    }
    for (var j = 1; j < parts.length; j++) { if (v == null) return undefined; v = v[parts[j]]; }
    return v;
  }
  function str(v) { return v == null || v === false ? '' : String(v); }
  function interp(text, scope) { return text.replace(HOLE, function (_, p) { return str(lookup(p, scope)); }); }
  function attrVal(raw, scope) {
    var m = raw.match(WHOLE);
    if (m) return lookup(m[1], scope);
    return raw.indexOf('{{') >= 0 ? interp(raw, scope) : raw;
  }

  // ---------- atributos HTML -> props React ----------
  var NAMES = {
    'class': 'className', 'for': 'htmlFor', tabindex: 'tabIndex', inputmode: 'inputMode', maxlength: 'maxLength',
    readonly: 'readOnly', autocomplete: 'autoComplete', autofocus: 'autoFocus', colspan: 'colSpan', rowspan: 'rowSpan',
    enterkeyhint: 'enterKeyHint', spellcheck: 'spellCheck', minlength: 'minLength', crossorigin: 'crossOrigin'
  };
  function propName(n) {
    if (NAMES[n]) return NAMES[n];
    if (/^on[a-z]+$/.test(n)) {
      var ev = n.slice(2);
      var map = { click: 'Click', input: 'Input', change: 'Change', keydown: 'KeyDown', keyup: 'KeyUp', submit: 'Submit',
        focus: 'Focus', blur: 'Blur', mousedown: 'MouseDown', mouseup: 'MouseUp', mouseenter: 'MouseEnter', mouseleave: 'MouseLeave',
        pointerdown: 'PointerDown', pointerup: 'PointerUp', touchstart: 'TouchStart', touchend: 'TouchEnd', dblclick: 'DoubleClick',
        scroll: 'Scroll', keypress: 'KeyPress', paste: 'Paste' };
      return 'on' + (map[ev] || (ev.charAt(0).toUpperCase() + ev.slice(1)));
    }
    if (/^(aria|data)-/.test(n)) return n;
    if (n.indexOf('-') > 0) return n.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); });
    return n;
  }
  function styleObj(css) {
    var out = {}, depth = 0, cur = '', decls = [];
    for (var i = 0; i < css.length; i++) {
      var c = css[i];
      if (c === '(') depth++; else if (c === ')') depth--;
      if (c === ';' && depth === 0) { decls.push(cur); cur = ''; } else cur += c;
    }
    decls.push(cur);
    decls.forEach(function (d) {
      var k = d.indexOf(':'); if (k < 0) return;
      var name = d.slice(0, k).trim(), val = d.slice(k + 1).trim();
      if (!name || val === '') return;
      if (name.indexOf('--') !== 0) name = name.replace(/^-ms-/, 'ms-').replace(/-([a-z])/g, function (_, ch) { return ch.toUpperCase(); });
      out[name] = val;
    });
    return out;
  }

  // Campos de texto não controlados: o valor do modelo só é aplicado quando muda entre renderizações
  // (os handlers guardam o que é digitado fora do estado, como no runtime original).
  class Field extends R.Component {
    componentDidMount() { this.last = this.props.v; }
    componentDidUpdate() {
      var el = this.el, v = this.props.v;
      if (el && v !== this.last) { var s = str(v); if (el.value !== s) el.value = s; }
      this.last = v;
    }
    render() {
      var self = this, p = Object.assign({}, this.props.p);
      p.ref = function (el) { self.el = el; };
      if (this.props.v !== undefined) p.defaultValue = str(this.props.v);
      return h(this.props.tag, p);
    }
  }

  // ---------- modelo -> elementos ----------
  function build(node, scope, key) {
    if (node.nodeType === 3) {
      var t = node.nodeValue;
      return t.indexOf('{{') >= 0 ? interp(t, scope) : t;
    }
    if (node.nodeType !== 1) return null;
    var tag = node.localName;
    if (tag === 'sc-if') {
      var cond = attrVal(node.getAttribute('value') || '', scope);
      if (!cond || (Array.isArray(cond) && !cond.length && false)) return null;
      return h(R.Fragment, { key: key }, kids(node, scope));
    }
    if (tag === 'sc-for') {
      var list = attrVal(node.getAttribute('list') || '', scope) || [];
      var as = node.getAttribute('as') || 'item';
      return h(R.Fragment, { key: key }, Array.prototype.map.call(list, function (it, i) {
        var s = {}; s[as] = it; s.$index = i;
        return h(R.Fragment, { key: (it && it.key != null) ? it.key : i }, kids(node, scope.concat([s])));
      }));
    }
    var props = { key: key }, value, hasValue = false;
    for (var a = 0; a < node.attributes.length; a++) {
      var at = node.attributes[a], n = at.name;
      if (n.indexOf('hint-') === 0) continue;
      var v = attrVal(at.value, scope);
      if (n === 'style') { props.style = styleObj(str(v)); continue; }
      if (n === 'value' && (tag === 'input' || tag === 'textarea' || tag === 'select')) { value = v; hasValue = true; continue; }
      props[propName(n)] = v;
    }
    if (tag === 'input' || tag === 'textarea') {
      if (tag === 'textarea' && !hasValue && node.textContent) { value = interp(node.textContent, scope); hasValue = true; }
      return h(Field, { key: key, tag: tag, p: Object.assign({}, props, { key: undefined }), v: hasValue ? value : undefined });
    }
    var ch = kids(node, scope);
    return ch.length ? h(tag, props, ch) : h(tag, props);
  }
  function kids(node, scope) {
    var out = [], c = node.firstChild, i = 0;
    for (; c; c = c.nextSibling, i++) {
      if (c.nodeType === 8) continue;
      var e = build(c, scope, i);
      if (e !== null && e !== '') out.push(e);
    }
    return out;
  }

  function start() {
    var host = document.querySelector('x-dc');
    if (!host) return;
    var helmet = host.querySelector('helmet');
    if (helmet) { while (helmet.firstChild) document.head.appendChild(helmet.firstChild); helmet.remove(); }
    var roots = Array.prototype.filter.call(host.childNodes, function (n) { return n.nodeType === 1; });

    class DCLogic extends R.Component {
      constructor(props) { super(props); this.state = this.state || {}; }
      renderVals() { return {}; }
      render() {
        var scope = [this.renderVals() || {}];
        var els = roots.map(function (n, i) { return build(n, scope, i); });
        return els.length === 1 ? els[0] : h(R.Fragment, null, els);
      }
    }
    var sc = document.querySelector('script[data-dc-script]');
    var Comp = new Function('DCLogic', 'React', sc.textContent + '\n;return Component;')(DCLogic, R);
    var props = {};
    try {
      var dp = JSON.parse(sc.getAttribute('data-props') || '{}');
      Object.keys(dp).forEach(function (k) { if (k.charAt(0) !== '$' && dp[k] && 'default' in dp[k]) props[k] = dp[k]['default']; });
    } catch (e) {}
    var mount = document.createElement('div');
    mount.id = 'dc-root';
    host.parentNode.insertBefore(mount, host);
    host.remove();
    RD.createRoot(mount).render(h(Comp, props));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
