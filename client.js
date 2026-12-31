/*
 * dsh-agent-panel —— DeepSeek Harness 子智能体常驻面板
 * 1) 右侧边栏新增常驻「智能体」标签页:大字树形展示全部子智能体
 *    - 点击行:在当前面板直接打开该子智能体对话(主对话窗口保持不变,
 *      智能体面板作为标签页保留,可随时切回)
 *    - 行尾按钮「📄」:打开该子智能体的职责文件(可设置 md 链接;右键修改链接,
 *      支持 http(s) URL、工作区相对/绝对路径、dsh-resource 地址;未设置时点击即设置)
 *    - 拖拽行可改变顺序:拖到分组行中间=放入分组,拖到边缘=排在分组前/后
 *    - 「+ 分组」创建两级自定义分组;分组可改名(✎)、删除(✕,子项回到根层)
 *    - ✎ 改显示名(不改动真实会话数据);改名后名字追加「-重启有效」标记,
 *      重启应用后标记消失、只显示纯名字,以此验证持久化生效
 *    - 改名会同步到右侧栏子智能体对话标签页的标题 chip(实时)
 *    - 改名/排序/分组通过 /ui-tweaks 持久化到 storageDomain,重启不丢
 *    - 右键子智能体行:「调整模型」(可选推理强度)、「调整权限」(完全权限与自动审查需勾选风险确认)
 *    - 右侧栏顶部标签栏(智能体/审批助手/需求…)及本面板工具栏可用滚轮横滑:向上向左、向下向右
 * 2) 费用参考:每行/分组合计/面板合计/主会话顶部栏,单价可自定义(默认 4 元/百万)
 * 3) 文件跳转:右侧栏第 1 个分栏里点击文件,直接在第 2 个分栏打开(最多 2 个分栏)
 * 4) 注入 CSS:加大 header 子智能体下拉树的点击区与字号;修复右侧栏小字与模糊
 *
 * 注意:GLOBAL_CSS 中的 dcrjZG_* / p2k40q_* 是当前 DSH 版本(0.4.0-rc.1)编译产物的
 * CSS Modules 哈希类名。DSH 升级后若失效,重新生成方法:
 *   从 app.asar 解出 @deepseek-ai/dsh-client-ui-subagent/lib/client.js 与
 *   @deepseek-ai/dsh-client-ui-sidebar-right/lib/client.js,
 *   用正则 /\.([A-Za-z0-9_-]+)_(row|metrics|label|secondaryLabel|disclosure|sidebarButton|clickarea)\{/
 *   与 entryDescription 的哈希替换下方类名前缀即可。
 */
window.__ModuleLoader__.load({
  id: 'dsh-agent-panel',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef } = React;
    const { createPortal } = require('react-dom');

    const TAB_KIND = 'agenttree';
    const TAB_ID = 'dsh-agent-panel';

    const MODE_LABEL = {
      'one-shot': '一次性',
      continuable: '可继续',
      unknown: '未知',
      external: '外部',
    };

    // 权限预设的稳定机器值与界面名称(来自官方 permission-presets)。
    const PERMISSION_NAMES = {
      'read-only': '仅可查看',
      'workspace-write': '工作区内修改',
      'danger-full-access': '完全权限',
      auto: '自动审查',
      custom: '自定义',
    };
    const AUTO_REVIEW_DESCRIPTION =
      '无沙箱运行；每次原生工具调用和 PTC 内层调用前由同一模型进行实验性审查。';

    // 官方对这两个模式要求显式风险确认;子智能体调整权限时沿用完全相同的门槛。
    const RISK_PRESETS = {
      'danger-full-access': {
        title: '确认启用完全权限？',
        description:
          '启用完全权限后，智能体将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任当前任务时使用。',
        acknowledge: '我已了解风险，并愿意继续',
        enable: '启用完全权限',
      },
      auto: {
        title: '确认启用自动审查（实验）？',
        description:
          '自动审查不使用沙箱。每次原生工具调用和 PTC 内层调用前，都会由与当前 agent 相同的模型进行审查；审查拒绝的调用由你批准或拒绝。此功能仍属实验性，可能误放行或误拒绝，并会消耗额外 token。',
        acknowledge: '我已了解这些风险，并愿意继续',
        enable: '启用自动审查',
      },
    };

    function permissionNameOf(option) {
      if (!option) return '';
      return PERMISSION_NAMES[option.value] || option.name || option.value || '';
    }

    function permissionDescriptionOf(option) {
      if (!option) return '';
      return option.value === 'auto' ? AUTO_REVIEW_DESCRIPTION : option.description || '';
    }

    function currentPermissionName(value) {
      return PERMISSION_NAMES[value] || value || '';
    }

    function remoteFailureMessage(result) {
      const error = result && result.error;
      if (typeof error === 'string') return error;
      if (error && typeof error === 'object') {
        const code = error.code ? String(error.code) : '';
        const message = error.message ? String(error.message) : '';
        if (code && message && message !== code) return code + '：' + message;
        return message || code || '请求失败';
      }
      return '请求失败，请稍后重试';
    }

    function errorMessageOf(error) {
      if (error && typeof error.message === 'string') return error.message;
      if (typeof error === 'string') return error;
      return '发生未知错误';
    }

    // ---- 费用参考价 ------------------------------------------------------
    // 参考价 = 单价(元/百万 tokens) × 该会话累计 tokens。
    // 默认 4 为占位值;面板头部「总价」后面有输入框可随时自定义,持久化保存。
    const AVG_PRICE_PER_MILLION = 4;

    function currentPrice(state) {
      const p = state && typeof state.price === 'number' ? state.price : null;
      return p != null && p > 0 ? p : AVG_PRICE_PER_MILLION;
    }

    function costOfUsage(usage, price) {
      if (!usage) return null;
      const p = typeof price === 'number' && price > 0 ? price : AVG_PRICE_PER_MILLION;
      const total =
        (usage.uncachedInputTokens || 0) +
        (usage.cacheWriteTokens || 0) +
        (usage.cacheReadTokens || 0) +
        (usage.outputTokens || 0);
      return (total * p) / 1e6;
    }

    function formatCost(yuan) {
      if (yuan == null) return '';
      if (yuan > 0 && yuan < 0.01) return '\u00A5<0.01';
      if (yuan >= 1000) return '\u00A5' + yuan.toFixed(0);
      return '\u00A5' + yuan.toFixed(2);
    }

    // 与 dsh-client-ui-subagent 相同的侧栏对话资源地址格式
    function subagentChatAddress(address) {
      const query = new URLSearchParams({
        parent: address.parentSessionId,
        mode: address.mode,
      });
      return 'dsh-resource://subagentchat/session/' + encodeURIComponent(address.childSessionId) + '?' + query;
    }

    // 模块级偏好存储:面板与标签页标题芯片共享,改名即时同步到 chip
    let prefsStore = { order: {}, names: {}, pending: {}, groups: {}, costs: {}, price: null, collapsedGroups: [], duties: {} };
    const prefsListeners = new Set();
    let prefsLoaded = false;

    function publishPrefs(next) {
      prefsStore = next;
      for (const listener of prefsListeners) listener();
    }

    function subscribePrefs(listener) {
      prefsListeners.add(listener);
      return () => {
        prefsListeners.delete(listener);
      };
    }

    // 分组定义桥接:寄存在 order 数组里的哨兵字符串,旧版主机也能保存
    // 格式:__gdef:<gid>|<name>|<childId csv>
    const GROUP_BRIDGE = '__gdef:';

    function encodeGroupBridge(gid, g) {
      return GROUP_BRIDGE + gid + '|' + g.name + '|' + (g.children || []).join(',');
    }

    function withBridges(state) {
      const order = {};
      for (const pid of Object.keys(state.order || {})) {
        const kept = (state.order[pid] || []).filter(
          (x) => typeof x !== 'string' || !x.startsWith(GROUP_BRIDGE),
        );
        const map = (state.groups && state.groups[pid]) || {};
        for (const gid of Object.keys(map)) {
          kept.push(encodeGroupBridge(gid, map[gid]));
        }
        order[pid] = kept;
      }
      return Object.assign({}, state, { order });
    }

    function ensurePrefsLoaded() {
      if (prefsLoaded) return;
      prefsLoaded = true;
      fetch('/ui-tweaks', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : {}))
        .then((data) => {
          // 桥接解码:旧版主机不支持 groups 字段,分组定义以 __gdef: 形式寄存在 order 里
          const rawOrder = (data && data.order) || {};
          const rawGroups = (data && data.groups) || {};
          const order = {};
          const groups = {};
          for (const pid of Object.keys(rawOrder)) {
            const kept = [];
            const decoded = {};
            for (const x of rawOrder[pid] || []) {
              if (typeof x === 'string' && x.startsWith(GROUP_BRIDGE)) {
                const parts = x.slice(GROUP_BRIDGE.length).split('|');
                const gid = parts[0];
                const name = parts[1];
                if (gid && name) {
                  decoded[gid] = { name, children: ((parts[2] || '').split(',').filter(Boolean)) };
                }
              } else {
                kept.push(x);
              }
            }
            order[pid] = kept;
            groups[pid] = Object.assign({}, decoded, rawGroups[pid] || {});
          }
          for (const pid of Object.keys(rawGroups)) {
            if (!groups[pid]) groups[pid] = rawGroups[pid];
          }
          publishPrefs({
            order,
            names: (data && data.names) || {},
            pending: (data && data.pending) || {},
            groups,
            costs: (data && data.costs) || {},
            price: typeof data.price === 'number' ? data.price : null,
            collapsedGroups: Array.isArray(data.collapsedGroups) ? data.collapsedGroups : [],
            duties: (data && data.duties) || {},
          });
          // 立即回写一次:让分组定义(桥接形式)进入服务器,重启前保住结构
          fetch('/ui-tweaks', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(prefsStore),
          }).catch(() => {});
        })
        .catch(() => {});
    }

    // 从 subagentchat 标签内容地址中取出子会话 id
    function parseSubagentChatChild(contentId) {
      const m = /^dsh-resource:\/\/subagentchat\/session\/([^?]+)/.exec(contentId || '');
      if (!m) return null;
      try {
        return decodeURIComponent(m[1]);
      } catch (e) {
        return m[1];
      }
    }

    // ---- 职责文件:构造 dsh-resource 文件地址并打开链接 ----
    function encodeAddrSegment(segment) {
      return encodeURIComponent(segment).replace(/%3A/gi, ':');
    }
    function encodeAddrPath(path) {
      return path.split('/').map(encodeAddrSegment).join('/');
    }
    function sessionFileAddress(sessionId, path) {
      const normalized = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
      return 'dsh-resource://file/session/' + encodeAddrSegment(sessionId) + '/' + encodeAddrPath(normalized);
    }
    function absoluteFileAddress(path) {
      const normalized = path.replace(/\\/g, '/');
      const unc = normalized.startsWith('//');
      const absolute = normalized.replace(/^\/+/, '');
      return 'dsh-resource://file/absolute/' + (unc ? '/' : '') + encodeAddrPath(absolute);
    }
    function openDutyLink(scope, sessionId, rawLink) {
      let link = String(rawLink || '').trim();
      if (!link) return false;
      if (/^https?:\/\//i.test(link)) {
        const browserTab =
          scope.sidebarRightTabs && typeof scope.sidebarRightTabs.get === 'function'
            ? scope.sidebarRightTabs.get('browser')
            : undefined;
        if (browserTab !== undefined) {
          scope.sidebarRight.openTab('browser', { params: { url: link } });
        } else {
          window.open(link, '_blank', 'noopener,noreferrer');
        }
        return true;
      }
      if (link.indexOf('dsh-resource://') === 0) {
        scope.sidebarRight.openResource(link);
        return true;
      }
      if (/^file:\/\//i.test(link)) {
        try {
          const url = new URL(link);
          let p = decodeURIComponent(url.pathname);
          if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
          link = p;
        } catch (err) {
          return false;
        }
      }
      const isAbsolute = /^[A-Za-z]:[\\/]/.test(link) || link.startsWith('/') || link.startsWith('\\\\');
      if (isAbsolute) {
        scope.sidebarRight.openResource(absoluteFileAddress(link));
      } else {
        if (!sessionId) return false;
        scope.sidebarRight.openResource(sessionFileAddress(sessionId, link));
      }
      return true;
    }

    // ---- 文件跳转:第 1 个侧边栏分栏点击文件 → 直接在第 2 个分栏打开 ----
    function isFileAddress(address) {
      return typeof address === 'string' && address.indexOf('dsh-resource://file') === 0;
    }

    // 读取侧边栏当前 docked 分栏的 pane id(按 DOM 列顺序)
    function sidebarPaneIds() {
      const ids = [];
      const scopes = [];
      const panel = document.querySelector('[data-sidebar-right-open], [data-sidebar-right-panel]');
      if (panel) {
        scopes.push(panel);
      } else {
        // 兜底:面板根找不到时,直接收集所有 docked 分栏
        for (const el of document.querySelectorAll('[data-dockkit-host="dock"]')) scopes.push(el);
      }
      for (const scope of scopes) {
        for (const el of scope.querySelectorAll('[data-dockkit-pane]')) {
          const id = el.dataset && el.dataset.dockkitPane;
          if (id && ids.indexOf(id) === -1) ids.push(id);
        }
      }
      return ids;
    }

    function installFilePaneRedirect(scope) {
      const svc = scope.sidebarRight;
      if (!svc || svc.__agentPanelFileRedirect) return () => {};
      const original = svc.openResourceIn;
      if (typeof original !== 'function') return () => {};
      svc.__agentPanelFileRedirect = true;
      try {
        console.info('[dsh-agent-panel] file-pane redirect installed, panes:', sidebarPaneIds());
      } catch (err) {
        /* 诊断日志,忽略 */
      }
      svc.openResourceIn = function (sessionId, address, options) {
        options = options || {};
        if (
          isFileAddress(address) &&
          options.paneId !== undefined &&
          options.preferNewPane !== true &&
          options.replaceTab === undefined
        ) {
          const paneIds = sidebarPaneIds();
          if (paneIds.indexOf(options.paneId) === 0) {
            // 点击发生在第 1 个分栏:已有第 2 个分栏就跳过去;只有一个分栏则新分一个
            if (paneIds.length >= 2) {
              options = Object.assign({}, options, { paneId: paneIds[1] });
            } else {
              options = Object.assign({}, options, { paneId: undefined, preferNewPane: true });
            }
          }
        }
        return original.call(svc, sessionId, address, options);
      };
      return () => {
        if (svc.__agentPanelFileRedirect) {
          svc.__agentPanelFileRedirect = false;
          svc.openResourceIn = original;
        }
      };
    }

    // ---- 右侧栏顶部标签栏:把上下滚轮映射为标签栏的左右滚动 ----
    function installRightbarTabWheelScroll() {
      const onWheel = (event) => {
        if (event.ctrlKey) return;
        const target = event.target;
        if (!target || typeof target.closest !== 'function') return;
        const strip = target.closest('[data-dockkit-strip]');
        if (!strip || !strip.closest('[data-sidebar-right-session]')) return;
        const tabs = strip.querySelector('[data-dockkit-strip-tabs]');
        if (!tabs) return;
        const maxScroll = tabs.scrollWidth - tabs.clientWidth;
        if (maxScroll <= 0) return;
        const primaryDelta =
          Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
        if (!primaryDelta) return;
        let delta = primaryDelta;
        if (event.deltaMode === 1) delta *= 16;
        else if (event.deltaMode === 2) delta *= tabs.clientWidth;
        event.preventDefault();
        // DSH 标签栏自带 scroll-behavior:smooth;滚轮需要即时跟手,不能被动画排队。
        const previousBehavior = tabs.style.scrollBehavior;
        tabs.style.scrollBehavior = 'auto';
        tabs.scrollLeft = Math.max(0, Math.min(maxScroll, tabs.scrollLeft + delta));
        tabs.style.scrollBehavior = previousBehavior;
      };
      document.addEventListener('wheel', onWheel, { passive: false, capture: true });
      return () => document.removeEventListener('wheel', onWheel, { capture: true });
    }

    const GLOBAL_CSS = [
      // 子智能体下拉面板加宽(稳定变量覆盖,不依赖哈希)
      '[data-subagent-panel]{--dsh-subagent-menu-width:min(420px,calc(100vw - 32px))}',
      // 下拉树:更大行高、字号与点击区
      '[data-subagent-panel] .dcrjZG_row{min-height:44px;padding:6px 8px 6px 11px;gap:8px}',
      '[data-subagent-panel] .dcrjZG_clickarea{gap:8px}',
      '[data-subagent-panel] .dcrjZG_label{font-size:14px;line-height:20px}',
      '[data-subagent-panel] .dcrjZG_secondaryLabel{color:var(--dsw-alias-label-secondary)}',
      '[data-subagent-panel] .dcrjZG_metrics{font-size:11px}',
      '[data-subagent-panel] .dcrjZG_disclosure::after{width:34px}',
      '[data-subagent-panel] .dcrjZG_sidebarButton{width:32px;height:32px}',
      // 右侧栏:指南页灰色描述 11px→12px 并提高对比度
      '[data-sidebar-right-open] .p2k40q_entryDescription{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      // 右侧栏内的子智能体对话:字体平滑渲染,消除模糊
      '[data-sidebar-right-open] [data-sidebar-chat]{-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}',
    ].join('\n');

    const PANEL_CSS = [
      '.uit-tree{display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:auto;padding:14px 12px;gap:2px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base)}',
      '.uit-header{display:flex;align-items:center;gap:8px;flex-wrap:nowrap;margin-bottom:8px;padding:0 2px;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l1) transparent}',
      '.uit-header::-webkit-scrollbar{height:6px}',
      '.uit-header::-webkit-scrollbar-track{background:transparent}',
      '.uit-header::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l1);border-radius:999px}',
      '.uit-header>*{flex:none}',
      '.uit-title{font-size:14px;font-weight:600;line-height:20px;white-space:nowrap}',
      '.uit-count{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.uit-status{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.uit-addgroup{flex:none;font-size:12px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:transparent;color:var(--dsw-alias-brand-primary);cursor:pointer}',
      '.uit-addgroup:hover{border-color:var(--dsw-alias-brand-primary)}',
      '.uit-refresh{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:1;cursor:pointer}',
      '.uit-refresh:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.uit-list{display:flex;flex-direction:column}',
      '.uit-row{display:flex;align-items:center;gap:8px;box-sizing:border-box;min-height:40px;padding:6px 8px;border-radius:8px;cursor:grab}',
      '.uit-row:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.uit-row-external{cursor:default;opacity:.7}',
      '.uit-caret,.uit-caret-spacer{flex:none;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center}',
      '.uit-caret{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:1;cursor:pointer;padding:0;border-radius:4px;transition:transform .12s ease}',
      '.uit-caret:hover{color:var(--dsw-alias-label-primary)}',
      '.uit-caret-open{transform:rotate(90deg)}',
      '.uit-dot{flex:none;width:8px;height:8px;border-radius:50%}',
      '.uit-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}',
      '.uit-name{font-size:14px;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.uit-sub{font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.uit-badge{flex:none;font-size:11px;line-height:18px;padding:0 8px;border:1px solid var(--dsw-alias-brand-primary);border-radius:999px;color:var(--dsw-alias-brand-primary)}',
      '.uit-cost{flex:none;font-size:12px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.uit-total{flex:none;font-size:12px;color:var(--dsw-alias-brand-primary);font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.uit-main-cost{font-size:12px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;white-space:nowrap;padding:2px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px}',
      '.uit-pricebox{flex:none;display:inline-flex;align-items:center;gap:2px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:2px 6px}',
      '.uit-pricebox:focus-within{border-color:var(--dsw-alias-brand-primary)}',
      '.uit-priceinput{width:46px;border:0;background:transparent;color:var(--dsw-alias-label-primary);font-size:12px;outline:none;font-variant-numeric:tabular-nums;text-align:right}',
      '.uit-priceunit{font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.uit-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1;cursor:pointer;opacity:0;transition:opacity .12s ease}',
      '.uit-row:hover .uit-btn{opacity:1}',
      '.uit-btn:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.uit-editform{display:flex;flex:1;min-width:0;gap:6px;align-items:center}',
      '.uit-editinput{flex:1;min-width:0;padding:4px 8px;border:1px solid var(--dsw-alias-brand-primary);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;outline:none}',
      '.uit-editok,.uit-editcancel{flex:none;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;padding:4px 8px;cursor:pointer}',
      '.uit-editok{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.uit-createform{padding:4px 2px 8px}',
      // 分组
      '.uit-group-row{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);min-height:38px}',
      '.uit-group-name{flex:1;min-width:0;font-size:13.5px;font-weight:600;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.uit-group-count{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary)}',
      '.uit-group-children{margin-left:18px;border-left:1px solid var(--dsw-alias-border-l1);padding-left:2px;display:flex;flex-direction:column}',
      // 拖拽提示
      '.uit-hint-before{box-shadow:inset 0 2px 0 var(--dsw-alias-brand-primary)}',
      '.uit-hint-after{box-shadow:inset 0 -2px 0 var(--dsw-alias-brand-primary)}',
      '.uit-hint-into{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.uit-children{border-left:1px solid var(--dsw-alias-border-l1);margin-left:12px}',
      '.uit-tabtitle{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.uit-empty{padding:28px 12px;text-align:center;font-size:13px;color:var(--dsw-alias-label-secondary)}',
      '.uit-error{padding:10px;font-size:12px;color:var(--dsw-alias-state-error-primary)}',
      // 子智能体右键菜单与设置对话框(Portal 到 body,不受侧栏滚动容器裁切)
      '.uit-ctxoverlay{position:fixed;inset:0;z-index:2147483000}',
      '.uit-ctxoverlay-modal{display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:16px;background:rgba(0,0,0,.32)}',
      '.uit-ctxmenu{position:fixed;z-index:1;box-sizing:border-box;width:220px;max-width:calc(100vw - 16px);padding:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 10px 28px rgba(0,0,0,.22);font-family:inherit}',
      '.uit-ctxmenu-title{padding:6px 9px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;font-weight:600;color:var(--dsw-alias-label-secondary)}',
      '.uit-ctxmenuitem{display:flex;flex-direction:column;align-items:flex-start;gap:1px;box-sizing:border-box;width:100%;padding:7px 9px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}',
      '.uit-ctxmenuitem:hover,.uit-ctxmenuitem:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}',
      '.uit-ctxmenuitem-label{font-size:13px;line-height:18px}',
      '.uit-ctxmenuitem-sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary)}',
      '.uit-ctxdialog{display:flex;flex-direction:column;box-sizing:border-box;width:min(440px,calc(100vw - 32px));max-height:min(680px,calc(100vh - 32px));overflow:hidden;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 18px 48px rgba(0,0,0,.3);font-family:inherit}',
      '.uit-ctxdialog-head{flex:none;display:flex;align-items:flex-start;gap:10px;padding:14px 14px 8px}',
      '.uit-ctxdialog-heading{flex:1;min-width:0}',
      '.uit-ctxdialog-title{font-size:15px;line-height:22px;font-weight:600}',
      '.uit-ctxdialog-subtitle{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      '.uit-ctxdialog-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;box-sizing:border-box;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:18px;line-height:1;cursor:pointer}',
      '.uit-ctxdialog-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.uit-ctxdialog-close:disabled{opacity:.4;cursor:default}',
      '.uit-ctxdialog-body{flex:1;min-height:0;display:flex;flex-direction:column;gap:8px;overflow:auto;padding:4px 14px 12px}',
      '.uit-ctxdialog-foot{flex:none;display:flex;justify-content:flex-end;gap:8px;padding:10px 14px 14px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.uit-ctxcurrent{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);word-break:break-word}',
      '.uit-ctxhint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.uit-ctxsection{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.uit-ctxsection-label{padding:2px 2px 0;font-size:11px;line-height:16px;font-weight:600;color:var(--dsw-alias-label-secondary)}',
      '.uit-ctxgroup{display:flex;flex-direction:column;gap:4px;min-width:0;margin-top:2px}',
      '.uit-ctxgroup-name{padding:2px 4px;font-size:12px;line-height:17px;font-weight:600;color:var(--dsw-alias-label-secondary)}',
      '.uit-ctxoption{display:flex;flex-direction:column;align-items:flex-start;gap:2px;box-sizing:border-box;width:100%;padding:8px 10px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}',
      '.uit-ctxoption:hover:not(:disabled),.uit-ctxoption:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}',
      '.uit-ctxoption-selected{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}',
      '.uit-ctxoption:disabled{opacity:.55;cursor:default}',
      '.uit-ctxoption-head{display:flex;align-items:center;gap:6px;width:100%;min-width:0}',
      '.uit-ctxoption-title{font-size:13px;line-height:19px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.uit-ctxoption-note{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:normal;word-break:break-word}',
      '.uit-ctxpill{flex:none;padding:0 6px;border:1px solid var(--dsw-alias-brand-primary);border-radius:999px;font-size:10px;line-height:16px;color:var(--dsw-alias-brand-primary)}',
      '.uit-ctxerror{box-sizing:border-box;width:100%;padding:9px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);white-space:pre-wrap;word-break:break-word}',
      '.uit-ctxloading{padding:18px 4px;font-size:12px;color:var(--dsw-alias-label-secondary);text-align:center}',
      '.uit-ctxrisk{box-sizing:border-box;padding:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:19px;white-space:pre-wrap}',
      '.uit-ctxcheck{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.uit-ctxcheck input{flex:none;margin:3px 0 0;accent-color:var(--dsw-alias-brand-primary)}',
      '.uit-ctxprimary,.uit-ctxsecondary{flex:none;padding:5px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;line-height:18px;cursor:pointer}',
      '.uit-ctxprimary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.uit-ctxprimary:hover:not(:disabled),.uit-ctxsecondary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.uit-ctxprimary:hover:not(:disabled){color:var(--dsw-alias-brand-primary)}',
      '.uit-ctxprimary:disabled,.uit-ctxsecondary:disabled{opacity:.45;cursor:default}',
    ].join('\n');

    function AgentTreeTab(props) {
      const sessionId = props.sessionId;
      const useSessions = props.useSessions;
      const useTabInfo = props.useTabInfo;
      const openChild = props.openChild;
      const openChildAside = props.openChildAside;
      const openDutyFile = props.openDutyFile;
      const refreshCatalog = props.refreshCatalog;
      const listModels = props.listModels;
      const selectSubagentModel = props.selectSubagentModel;
      const listPermissions = props.listPermissions;
      const setSubagentPermission = props.setSubagentPermission;

      useTabInfo();
      const projections = useSessions((state) => state.projectionsBySession);
      const summaries = useSessions((state) => state.byId);
      const [expanded, setExpanded] = useState(() => new Set());
      const [prefs, setPrefsLocal] = useState(() => prefsStore);
      const [saveStatus, setSaveStatus] = useState('');
      const [editingId, setEditingId] = useState(null);
      const [editValue, setEditValue] = useState('');
      const [editingDutyId, setEditingDutyId] = useState(null);
      const [dutyEditValue, setDutyEditValue] = useState('');
      const [editingGroupId, setEditingGroupId] = useState(null);
      const [groupEditValue, setGroupEditValue] = useState('');
      const [creatingGroup, setCreatingGroup] = useState(false);
      const [newGroupName, setNewGroupName] = useState('');
      const [dragSource, setDragSource] = useState(null);
      const [dropHint, setDropHint] = useState(null);
      const [priceInput, setPriceInput] = useState('');
      const [ctxMenu, setCtxMenu] = useState(null);
      const [ctxDialog, setCtxDialog] = useState(null);
      const ctxRequest = useRef(0);
      const headerRef = useRef(null);

      useEffect(() => {
        // 会话切换时关闭属于旧会话的浮层,并让未完成的响应失效。
        ctxRequest.current += 1;
        setCtxMenu(null);
        setCtxDialog(null);
        if (sessionId) refreshCatalog(sessionId);
      }, [sessionId]);

      // Esc 关闭菜单/对话框;写入进行中时保留浮层,等待请求结束。
      useEffect(() => {
        if (!ctxMenu && !ctxDialog) return undefined;
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          if (ctxDialog) closeContextDialog();
          else setCtxMenu(null);
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [ctxMenu, ctxDialog]);

      // 顶部栏:滚轮向上→左滑,向下→右滑;横滑到尽头也不带动下方列表纵向滚动。
      useEffect(() => {
        const header = headerRef.current;
        if (!header) return undefined;
        const onHeaderWheel = (event) => {
          const maxScroll = header.scrollWidth - header.clientWidth;
          if (maxScroll <= 0) return;
          const primaryDelta =
            Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
          if (!primaryDelta) return;
          let delta = primaryDelta;
          if (event.deltaMode === 1) delta *= 16;
          else if (event.deltaMode === 2) delta *= header.clientWidth;
          event.preventDefault();
          header.scrollLeft = Math.max(0, Math.min(maxScroll, header.scrollLeft + delta));
        };
        header.addEventListener('wheel', onHeaderWheel, { passive: false });
        return () => header.removeEventListener('wheel', onHeaderWheel);
      }, []);

      // 订阅全局偏好(与标签页标题芯片共享,改名即时同步到 chip)
      useEffect(() => {
        ensurePrefsLoaded();
        return subscribePrefs(() => setPrefsLocal(prefsStore));
      }, []);

      function persist(next) {
        // 部分更新合并到完整状态,避免丢 costs 等字段;分组定义同步写成桥接哨兵
        const merged = withBridges(Object.assign({}, prefs, next));
        publishPrefs(merged);
        setSaveStatus('保存中…');
        fetch('/ui-tweaks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(merged),
        })
          .then((r) => {
            if (r.ok) {
              setSaveStatus('已保存');
              return;
            }
            setSaveStatus('保存失败:接口不可用');
          })
          .catch(() => {
            setSaveStatus('保存失败:无法连接');
          });
      }

      const root = projections[sessionId];
      const state = root ? root.state : 'idle';
      const entries =
        root && root.values && Array.isArray(root.values.subagentCatalog)
          ? root.values.subagentCatalog
          : [];

      const runningCount = entries.filter(
        (e) => summaries[e.id] && summaries[e.id].running === true,
      ).length;

      // 费用参考价:单价(元/百万 tokens) × tokens
      function shownCostOf(summary) {
        if (!summary || !summary.projectionValues) return null;
        return costOfUsage(summary.projectionValues.tokenUsage, currentPrice(prefs));
      }

      function commitPrice() {
        const v = parseFloat(priceInput);
        if (!Number.isFinite(v) || v <= 0) {
          setPriceInput('');
          return;
        }
        const rounded = Math.round(v * 1000) / 1000;
        persist({ price: rounded });
        setPriceInput('');
      }

      const entriesById = new Map(entries.map((e) => [e.id, e]));
      const groupMap = prefs.groups[sessionId] || {};
      const sectionIds = prefs.order[sessionId] || [];
      // 分组折叠状态:来自持久化偏好(跨重启保留)
      const collapsedGroups = new Set(Array.isArray(prefs.collapsedGroups) ? prefs.collapsedGroups : []);

      // ---- 展示模型:section = 分组节 | 根层智能体节 ------------------------
      function buildSections() {
        const known = new Set(entries.map((e) => e.id));
        const used = new Set();
        const list = [];
        for (const id of sectionIds) {
          if (typeof id === 'string' && id.startsWith(GROUP_BRIDGE)) continue;
          const g = groupMap[id];
          if (g) {
            const children = (g.children || []).filter((c) => known.has(c));
            for (const c of children) used.add(c);
            list.push({ kind: 'group', id, name: g.name, children });
          } else if (known.has(id)) {
            used.add(id);
            list.push({ kind: 'agent', id });
          } else if (/^g[a-z0-9]{4,}$/i.test(id)) {
            // 历史遗留的无定义分组 id:保留占位分组,避免结构凭空消失
            list.push({ kind: 'group', id, name: '未命名分组', children: [] });
          }
        }
        for (const e of entries) {
          if (!used.has(e.id)) list.push({ kind: 'agent', id: e.id });
        }
        return list;
      }

      // ---- 状态变更辅助 ------------------------------------------------
      function persistAll(partial) {
        persist(Object.assign({}, prefs, partial));
      }

      // 把智能体从所有分组与根层序列里摘出来
      function stripAgent(agentId) {
        const nextGroups = {};
        for (const [pk, map] of Object.entries(prefs.groups)) {
          let changed = false;
          const clean = {};
          for (const [gid, g] of Object.entries(map)) {
            const children = (g.children || []).filter((c) => c !== agentId);
            if (children.length !== (g.children || []).length) changed = true;
            clean[gid] = { name: g.name, children };
          }
          nextGroups[pk] = changed ? clean : map;
        }
        const nextOrder = {};
        for (const [pk, list] of Object.entries(prefs.order)) {
          nextOrder[pk] = (list || []).filter((x) => x !== agentId);
        }
        return { groups: nextGroups, order: nextOrder };
      }

      function dropAgentIntoGroup(agentId, groupId) {
        const { groups: g0, order: o0 } = stripAgent(agentId);
        const map = g0[sessionId] || {};
        const cur = map[groupId];
        if (!cur) return;
        const children = (cur.children || []).slice();
        children.push(agentId);
        const nextGroups = Object.assign({}, g0, {
          [sessionId]: Object.assign({}, map, { [groupId]: { name: cur.name, children } }),
        });
        persist({ order: o0, names: prefs.names, pending: prefs.pending, groups: nextGroups });
      }

      function setRootSequence(nextIds) {
        persistAll({ order: Object.assign({}, prefs.order, { [sessionId]: nextIds }) });
      }

      // 按当前展示序列重建根层顺序,天然兼容「新出现、尚未登记」的智能体
      function moveGroupSection(groupId, sectionId, pos) {
        const next = [];
        for (const s of built) {
          if (s.id === groupId) continue;
          if (s.id === sectionId && pos === 'before') next.push(groupId);
          next.push(s.id);
          if (s.id === sectionId && pos === 'after') next.push(groupId);
        }
        if (!next.includes(groupId)) next.push(groupId);
        setRootSequence(next);
      }

      function insertAgentAtSection(agentId, sectionId, pos) {
        const { groups: g0 } = stripAgent(agentId);
        const next = [];
        for (const s of built) {
          if (s.id === agentId) continue;
          if (s.id === sectionId && pos === 'before') next.push(agentId);
          next.push(s.id);
          if (s.id === sectionId && pos === 'after') next.push(agentId);
        }
        if (!next.includes(agentId)) next.push(agentId);
        persist({
          order: Object.assign({}, prefs.order, { [sessionId]: next }),
          names: prefs.names,
          pending: prefs.pending,
          groups: g0,
        });
      }

      function moveAgentWithinGroup(agentId, targetAgentId, pos) {
        let targetGroupId = null;
        for (const [gid, g] of Object.entries(groupMap)) {
          if ((g.children || []).includes(targetAgentId)) {
            targetGroupId = gid;
            break;
          }
        }
        if (targetGroupId === null) {
          insertAgentAtSection(agentId, targetAgentId, pos);
          return;
        }
        const { groups: g0, order: o0 } = stripAgent(agentId);
        const map = g0[sessionId] || {};
        const cur = map[targetGroupId];
        if (!cur) return;
        const children = (cur.children || []).slice();
        let at = children.indexOf(targetAgentId);
        if (at === -1) at = children.length;
        else at += pos === 'after' ? 1 : 0;
        children.splice(at, 0, agentId);
        const nextGroups = Object.assign({}, g0, {
          [sessionId]: Object.assign({}, map, { [targetGroupId]: { name: cur.name, children } }),
        });
        persist({ order: o0, names: prefs.names, pending: prefs.pending, groups: nextGroups });
      }

      function applyDrop(target, pos) {
        if (!dragSource || !target || !pos) return;
        const src = dragSource;
        // 拖到自身 = 无操作,避免目标被摘除后落入「追加到末尾」的兜底分支
        if (src.type === target.kind && src.id === target.id) return;
        // 分组拖到自己成员行上 = 无操作(避免分组自身被摘除后落到末尾)
        if (src.type === 'group' && target.kind === 'agent' && target.groupId === src.id) return;
        if (src.type === 'group') {
          if (target.kind === 'group') {
            moveGroupSection(src.id, target.id, pos === 'into' ? 'after' : pos);
          } else if (target.kind === 'agent') {
            const anchor = target.groupId ? target.groupId : target.id;
            moveGroupSection(src.id, anchor, pos);
          }
        } else if (src.type === 'agent') {
          if (target.kind === 'group') {
            if (pos === 'into') dropAgentIntoGroup(src.id, target.id);
            else insertAgentAtSection(src.id, target.id, pos);
          } else if (target.kind === 'agent') {
            moveAgentWithinGroup(src.id, target.id, pos);
          }
        }
      }

      // ---- 分组操作 ----------------------------------------------------
      function createGroup() {
        const name = newGroupName.trim();
        if (!name) {
          setCreatingGroup(false);
          return;
        }
        const gid = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const map = Object.assign({}, groupMap, { [gid]: { name, children: [] } });
        const list = sectionIds.slice();
        list.push(gid);
        persist({
          order: Object.assign({}, prefs.order, { [sessionId]: list }),
          names: prefs.names,
          pending: prefs.pending,
          groups: Object.assign({}, prefs.groups, { [sessionId]: map }),
        });
        setCreatingGroup(false);
        setNewGroupName('');
      }

      function saveGroupRename(groupId) {
        const name = groupEditValue.trim();
        const map = Object.assign({}, groupMap);
        if (name && map[groupId]) {
          map[groupId] = { name, children: map[groupId].children };
        }
        persist({
          order: prefs.order,
          names: prefs.names,
          pending: prefs.pending,
          groups: Object.assign({}, prefs.groups, { [sessionId]: map }),
        });
        setEditingGroupId(null);
      }

      function deleteGroup(groupId) {
        const map = Object.assign({}, groupMap);
        const g = map[groupId];
        delete map[groupId];
        const list = sectionIds.filter((x) => x !== groupId);
        for (const c of (g && g.children) || []) {
          if (!list.includes(c)) list.push(c);
        }
        persist({
          order: Object.assign({}, prefs.order, { [sessionId]: list }),
          names: prefs.names,
          pending: prefs.pending,
          groups: Object.assign({}, prefs.groups, { [sessionId]: map }),
        });
      }

      function toggleGroupCollapse(groupId) {
        const list = Array.isArray(prefs.collapsedGroups) ? prefs.collapsedGroups.slice() : [];
        const idx = list.indexOf(groupId);
        if (idx !== -1) list.splice(idx, 1);
        else list.push(groupId);
        // 折叠状态持久化:跨面板开关、跨重启保留
        persist({ collapsedGroups: list });
      }

      // ---- 智能体改名 --------------------------------------------------
      function saveRename(entry) {
        const t = editValue.trim();
        const names = Object.assign({}, prefs.names);
        const pending = Object.assign({}, prefs.pending);
        if (t) {
          names[entry.id] = t;
          pending[entry.id] = true;
        } else {
          delete names[entry.id];
          delete pending[entry.id];
        }
        persist({ order: prefs.order, names, pending, groups: prefs.groups });
        setEditingId(null);
      }

      // ---- 职责文件链接 --------------------------------------------------
      function saveDutyLink(entry) {
        const t = dutyEditValue.trim();
        const duties = Object.assign({}, prefs.duties || {});
        if (t) duties[entry.id] = t;
        else delete duties[entry.id];
        persist({ duties });
        setEditingDutyId(null);
      }

      function displayName(entry) {
        const alias = prefs.names[entry.id];
        const base =
          alias ||
          entry.label ||
          (summaries[entry.id] && summaries[entry.id].title) ||
          entry.name ||
          entry.id;
        if (alias && prefs.pending[entry.id]) return base + '-重启有效';
        return base;
      }

      // ---- 子智能体子树(子智能体的子智能体)展开 -------------------------
      function toggleBranch(entry) {
        const childEntries =
          projections[entry.id] && projections[entry.id].values &&
          Array.isArray(projections[entry.id].values.subagentCatalog)
            ? projections[entry.id].values.subagentCatalog
            : [];
        if (childEntries.length === 0) return;
        setExpanded((prev) => {
          const next = new Set(prev);
          if (next.has(entry.id)) next.delete(entry.id);
          else {
            next.add(entry.id);
            refreshCatalog(entry.id);
          }
          return next;
        });
      }

      // ---- 拖拽事件 ----------------------------------------------------
      function rowDragStart(e, src) {
        try {
          e.dataTransfer.setData('text/plain', src.type + ':' + src.id);
          e.dataTransfer.effectAllowed = 'move';
        } catch (err) {
          /* 仅用于部分浏览器兼容 */
        }
        setDragSource(src);
      }

      function rowDragOver(e, target, kind) {
        e.preventDefault();
        e.stopPropagation();
        if (!dragSource) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
        let pos;
        if (kind === 'group' && dragSource.type === 'agent') {
          pos = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'into';
        } else {
          pos = ratio < 0.5 ? 'before' : 'after';
        }
        setDropHint(Object.assign({}, target, { pos }));
      }

      function rowDrop(e, target) {
        e.preventDefault();
        e.stopPropagation();
        if (!dropHint || dropHint.kind !== target.kind || dropHint.id !== target.id) return;
        applyDrop(target, dropHint.pos);
        setDragSource(null);
        setDropHint(null);
      }

      function rowDragEnd() {
        setDragSource(null);
        setDropHint(null);
      }

      function hintClass(target) {
        if (!dropHint || dropHint.kind !== target.kind || dropHint.id !== target.id) return '';
        if (dropHint.pos === 'before') return ' uit-hint-before';
        if (dropHint.pos === 'after') return ' uit-hint-after';
        return ' uit-hint-into';
      }

      // ---- 行渲染 ------------------------------------------------------
      function renderAgentRow(entry, level, parentId, groupId) {
        const summary = summaries[entry.id];
        const running = summary && summary.running === true;
        const timing = summary && summary.projectionValues && summary.projectionValues.subagentTiming;
        const completed = timing && timing.lastTurnCompleted === true;
        const external = entry.mode === 'external';
        const childEntries =
          projections[entry.id] && projections[entry.id].values &&
          Array.isArray(projections[entry.id].values.subagentCatalog)
            ? projections[entry.id].values.subagentCatalog
            : [];
        const hasChildren = !external && childEntries.length > 0;
        const isExpanded = hasChildren && expanded.has(entry.id);
        const title = displayName(entry);
        const sub = external
          ? '外部执行'
          : entry.name && entry.name !== title
            ? entry.name
            : MODE_LABEL[entry.mode] || '';
        const editing = editingId === entry.id;
        const editingDuty = editingDutyId === entry.id;
        const dutyLink = (prefs.duties && prefs.duties[entry.id]) || '';
        const target = { kind: 'agent', id: entry.id, groupId: groupId || null };
        const yuan = shownCostOf(summary);

        return h(
          'div',
          { key: entry.id, className: 'uit-node' },
          h(
            'div',
            {
              className: 'uit-row' + (external ? ' uit-row-external' : '') + hintClass(target),
              style: { paddingLeft: 8 + level * 18 },
              title: external ? undefined : '点击在当前面板打开;拖拽可排序或放入分组',
              draggable: !editing && !editingDuty,
              onDragStart: (e) => {
                if (!editing && !editingDuty) rowDragStart(e, { type: 'agent', id: entry.id });
              },
              onDragOver: (e) => {
                if (dragSource) rowDragOver(e, target, 'agent');
              },
              onDrop: (e) => rowDrop(e, target),
              onDragEnd: rowDragEnd,
              onContextMenu: (e) => {
                // 行内改名/职责链接编辑保留输入框的原生右键菜单。
                if (editing || editingDuty) return;
                e.preventDefault();
                e.stopPropagation();
                ctxRequest.current += 1;
                setCtxDialog(null);
                setCtxMenu({ entry, x: e.clientX, y: e.clientY });
              },
              onClick: () => {
                if (!external && !editing && !editingDuty) openChildAside(entry);
              },
            },
            hasChildren
              ? h(
                  'button',
                  {
                    className: 'uit-caret' + (isExpanded ? ' uit-caret-open' : ''),
                    title: isExpanded ? '折叠' : '展开',
                    onClick: (e) => {
                      e.stopPropagation();
                      toggleBranch(entry);
                    },
                  },
                  '\u25B6',
                )
              : h('span', { className: 'uit-caret-spacer' }, '\u22EE'),
            h('span', {
              className: 'uit-dot',
              style: {
                background: running
                  ? 'var(--dsw-alias-brand-primary)'
                  : completed
                    ? 'var(--dsw-alias-state-success-primary)'
                    : 'var(--dsw-alias-state-idle-primary)',
              },
            }),
            editingDuty
              ? h(
                  'form',
                  {
                    className: 'uit-editform',
                    draggable: false,
                    onClick: (e) => e.stopPropagation(),
                    onSubmit: (e) => {
                      e.preventDefault();
                      saveDutyLink(entry);
                    },
                  },
                  h('input', {
                    className: 'uit-editinput',
                    type: 'text',
                    value: dutyEditValue,
                    placeholder: '职责文件 md 链接(URL/相对路径/绝对路径,留空清除)',
                    autoFocus: true,
                    draggable: false,
                    onChange: (e) => setDutyEditValue(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === 'Escape') setEditingDutyId(null);
                      e.stopPropagation();
                    },
                  }),
                  h('button', { type: 'submit', className: 'uit-editok' }, '保存'),
                  h('button', { type: 'button', className: 'uit-editcancel', onClick: () => setEditingDutyId(null) }, '取消'),
                )
              : editing
              ? h(
                  'form',
                  {
                    className: 'uit-editform',
                    draggable: false,
                    onClick: (e) => e.stopPropagation(),
                    onSubmit: (e) => {
                      e.preventDefault();
                      saveRename(entry);
                    },
                  },
                  h('input', {
                    className: 'uit-editinput',
                    type: 'text',
                    value: editValue,
                    placeholder: '显示名(留空恢复原名)',
                    autoFocus: true,
                    draggable: false,
                    onChange: (e) => setEditValue(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === 'Escape') setEditingId(null);
                      e.stopPropagation();
                    },
                  }),
                  h('button', { type: 'submit', className: 'uit-editok' }, '保存'),
                  h('button', { type: 'button', className: 'uit-editcancel', onClick: () => setEditingId(null) }, '取消'),
                )
              : h(
                  'div',
                  { className: 'uit-text' },
                  h('span', { className: 'uit-name' }, title),
                  sub ? h('span', { className: 'uit-sub' }, sub) : null,
                ),
            running ? h('span', { className: 'uit-badge' }, '运行中') : null,
            yuan != null
              ? h(
                  'span',
                  {
                    className: 'uit-cost',
                    title: '参考价:单价 \u00D7 tokens',
                  },
                  formatCost(yuan),
                )
              : null,
            h('button', {
              className: 'uit-btn',
              title: '改显示名(改名后带「-重启有效」标记,重启后只显示新名)',
              onClick: (e) => {
                e.stopPropagation();
                setEditingId(entry.id);
                setEditValue(prefs.names[entry.id] || '');
              },
            }, '\u270E'),
            h('button', {
              className: 'uit-btn',
              title: dutyLink ? '打开职责文件(右键修改链接)' : '设置职责文件链接(md 链接或路径)',
              onClick: (e) => {
                e.stopPropagation();
                if (editingDuty) return;
                if (dutyLink) openDutyFile(entry, dutyLink);
                else {
                  setEditingDutyId(entry.id);
                  setDutyEditValue('');
                }
              },
              onContextMenu: (e) => {
                e.preventDefault();
                e.stopPropagation();
                setEditingDutyId(entry.id);
                setDutyEditValue(dutyLink);
              },
            }, '\uD83D\uDCC4'),
          ),
          isExpanded
            ? h(
                'div',
                { className: 'uit-children' },
                childEntries.map((e) => renderAgentRow(e, level + 1, entry.id, null)),
              )
            : null,
        );
      }

      function renderGroupSection(section) {
        const collapsed = collapsedGroups.has(section.id);
        const editing = editingGroupId === section.id;
        const target = { kind: 'group', id: section.id, groupId: null };
        let groupYuan = 0;
        let groupHasCost = false;
        let runningInGroup = 0;
        for (const cid of section.children) {
          const cs = summaries[cid];
          if (cs && cs.running === true) runningInGroup += 1;
          const c = shownCostOf(cs);
          if (c != null) {
            groupYuan += c;
            groupHasCost = true;
          }
        }
        return h(
          'div',
          { key: section.id, className: 'uit-node' },
          h(
            'div',
            {
              className: 'uit-row uit-group-row' + hintClass(target),
              title: '拖拽排序;拖到分组中间放入,边缘排在前后;点击折叠/展开',
              draggable: !editing,
              onDragStart: (e) => {
                if (!editing) rowDragStart(e, { type: 'group', id: section.id });
              },
              onDragOver: (e) => {
                if (dragSource) rowDragOver(e, target, 'group');
              },
              onDrop: (e) => rowDrop(e, target),
              onDragEnd: rowDragEnd,
              onClick: () => {
                if (!editing) toggleGroupCollapse(section.id);
              },
            },
            h('button', {
              className: 'uit-caret' + (collapsed ? '' : ' uit-caret-open'),
              title: collapsed ? '展开分组' : '折叠分组',
              onClick: (e) => {
                e.stopPropagation();
                toggleGroupCollapse(section.id);
              },
            }, '\u25B6'),
            editing
              ? h(
                  'form',
                  {
                    className: 'uit-editform',
                    draggable: false,
                    onClick: (e) => e.stopPropagation(),
                    onSubmit: (e) => {
                      e.preventDefault();
                      saveGroupRename(section.id);
                    },
                  },
                  h('input', {
                    className: 'uit-editinput',
                    type: 'text',
                    value: groupEditValue,
                    placeholder: '分组名称',
                    autoFocus: true,
                    draggable: false,
                    onChange: (e) => setGroupEditValue(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === 'Escape') setEditingGroupId(null);
                      e.stopPropagation();
                    },
                  }),
                  h('button', { type: 'submit', className: 'uit-editok' }, '保存'),
                  h('button', { type: 'button', className: 'uit-editcancel', onClick: () => setEditingGroupId(null) }, '取消'),
                )
              : h('span', { className: 'uit-group-name' }, section.name),
            h('span', { className: 'uit-group-count' }, section.children.length + ' 个'),
            runningInGroup > 0
              ? h(
                  'span',
                  {
                    className: 'uit-badge',
                    title: '该分组内有 ' + runningInGroup + ' 个正在运行',
                  },
                  runningInGroup + ' 项运行中',
                )
              : null,
            groupHasCost
              ? h('span', { className: 'uit-cost', title: '分组参考费用(均价 \u00D7 tokens)' }, formatCost(groupYuan))
              : null,
            h('button', {
              className: 'uit-btn',
              title: '分组改名',
              onClick: (e) => {
                e.stopPropagation();
                setEditingGroupId(section.id);
                setGroupEditValue(section.name || '');
              },
            }, '\u270E'),
            h('button', {
              className: 'uit-btn',
              title: '删除分组(子项回到根层,不删除智能体)',
              onClick: (e) => {
                e.stopPropagation();
                deleteGroup(section.id);
              },
            }, '\u00D7'),
          ),
          collapsed
            ? null
            : h(
                'div',
                { className: 'uit-group-children' },
                section.children
                  .map((cid) => entriesById.get(cid))
                  .filter(Boolean)
                  .map((entry) => renderAgentRow(entry, 0, sessionId, section.id)),
              ),
        );
      }

      // ---- 子智能体右键菜单:只调整单个子智能体的模型或权限 ----------------
      function currentModelOf(entryId) {
        const loaded = projections[entryId] && projections[entryId].values;
        const listed = summaries[entryId] && summaries[entryId].projectionValues;
        const loadedView = loaded && loaded.modelSelection;
        const listedView = listed && listed.modelSelection;
        return (
          (loadedView && (loadedView.next || loadedView.lastUsed)) ||
          (listedView && (listedView.next || listedView.lastUsed)) ||
          null
        );
      }

      function currentPermissionOf(entryId) {
        const loaded = projections[entryId] && projections[entryId].values;
        const listed = summaries[entryId] && summaries[entryId].projectionValues;
        return (
          (loaded && loaded.permissions && loaded.permissions.currentValue) ||
          (listed && listed.permissions && listed.permissions.currentValue) ||
          ''
        );
      }

      function modelSelectionLabel(selection) {
        if (!selection) return '';
        const base = [selection.provider, selection.model].filter(Boolean).join(' / ');
        return base + (selection.reasoningEffort ? ' \u00B7 ' + selection.reasoningEffort : '');
      }

      function loadContextCatalog(kind, entry, token) {
        let pending;
        try {
          if (kind === 'model') {
            if (typeof listModels !== 'function') throw new Error('当前 DSH 没有提供模型目录接口');
            pending = listModels();
          } else {
            if (typeof listPermissions !== 'function') throw new Error('当前 DSH 没有提供权限目录接口');
            pending = listPermissions();
          }
        } catch (error) {
          if (ctxRequest.current === token) {
            setCtxDialog((d) =>
              d && d.entry.id === entry.id
                ? Object.assign({}, d, { loading: false, error: errorMessageOf(error) })
                : d,
            );
          }
          return;
        }
        Promise.resolve(pending)
          .then((result) => {
            if (ctxRequest.current !== token) return;
            if (!result || result.ok !== true) throw new Error(remoteFailureMessage(result));
            if (!result.value) {
              throw new Error(kind === 'model' ? '没有读取到模型目录' : '没有读取到权限目录');
            }
            setCtxDialog((d) => {
              if (!d || d.entry.id !== entry.id || d.kind !== kind) return d;
              return Object.assign({}, d, { loading: false, error: '', catalog: result.value });
            });
          })
          .catch((error) => {
            if (ctxRequest.current !== token) return;
            setCtxDialog((d) =>
              d && d.entry.id === entry.id && d.kind === kind
                ? Object.assign({}, d, { loading: false, error: errorMessageOf(error) })
                : d,
            );
          });
      }

      function openContextDialog(entry, kind) {
        const token = ++ctxRequest.current;
        setCtxMenu(null);
        setCtxDialog({
          entry,
          kind,
          catalog: null,
          loading: true,
          error: '',
          busy: false,
          stage: 'catalog',
          route: null,
          effort: '',
          pendingPreset: null,
          acknowledged: false,
        });
        loadContextCatalog(kind, entry, token);
      }

      function retryContextDialog() {
        if (!ctxDialog || ctxDialog.busy) return;
        const token = ++ctxRequest.current;
        const entry = ctxDialog.entry;
        const kind = ctxDialog.kind;
        setCtxDialog(
          Object.assign({}, ctxDialog, {
            catalog: null,
            loading: true,
            error: '',
            stage: 'catalog',
            route: null,
            pendingPreset: null,
            acknowledged: false,
          }),
        );
        loadContextCatalog(kind, entry, token);
      }

      function closeContextDialog() {
        // 模型选择/权限写入进行中时不关闭,避免用户误以为操作已被取消。
        if (ctxDialog && ctxDialog.busy) return;
        ctxRequest.current += 1;
        setCtxDialog(null);
      }

      function applySubagentModel(provider, model, effort) {
        if (!ctxDialog || ctxDialog.busy) return;
        if (typeof selectSubagentModel !== 'function') {
          setCtxDialog((d) =>
            d ? Object.assign({}, d, { error: '当前 DSH 没有提供子智能体模型选择接口' }) : d,
          );
          return;
        }
        const entry = ctxDialog.entry;
        const token = ctxRequest.current;
        const request = { childSessionId: entry.id, provider, model };
        if (effort) request.reasoningEffort = effort;
        setCtxDialog((d) => (d ? Object.assign({}, d, { busy: true, error: '' }) : d));
        Promise.resolve()
          .then(() => selectSubagentModel(request))
          .then((result) => {
            if (ctxRequest.current !== token) return;
            if (!result || result.ok !== true) throw new Error(remoteFailureMessage(result));
            setCtxDialog(null);
            setSaveStatus('模型已更新');
            if (entry.id) refreshCatalog(entry.id);
          })
          .catch((error) => {
            if (ctxRequest.current !== token) return;
            setCtxDialog((d) =>
              d ? Object.assign({}, d, { busy: false, error: errorMessageOf(error) }) : d,
            );
          });
      }

      function chooseSubagentModel(group, model) {
        if (!ctxDialog || ctxDialog.busy) return;
        const efforts =
          model.reasoning && Array.isArray(model.reasoning.efforts)
            ? model.reasoning.efforts
            : [];
        if (efforts.length === 0) {
          applySubagentModel(group.id, model.id, undefined);
          return;
        }
        const current = currentModelOf(ctxDialog.entry.id);
        let effort = '';
        if (
          current &&
          current.provider === group.id &&
          current.model === model.id &&
          efforts.some((item) => item.id === current.reasoningEffort)
        ) {
          effort = current.reasoningEffort;
        }
        if (!effort) {
          const defaultEffort = model.reasoning && model.reasoning.defaultEffort;
          effort = efforts.some((item) => item.id === defaultEffort)
            ? defaultEffort
            : efforts[0].id;
        }
        setCtxDialog((d) => {
          if (!d) return d;
          return Object.assign({}, d, {
            stage: 'effort',
            route: {
              provider: group.id,
              providerName: group.name || group.id,
              model: model.id,
              modelName: model.name || model.id,
              description: model.description || '',
              efforts,
            },
            effort,
            error: '',
            acknowledged: false,
          });
        });
      }

      function applySubagentPermission(preset) {
        if (!ctxDialog || ctxDialog.busy) return;
        if (typeof setSubagentPermission !== 'function') {
          setCtxDialog((d) =>
            d ? Object.assign({}, d, { error: '当前 DSH 没有提供子智能体权限设置接口' }) : d,
          );
          return;
        }
        const entry = ctxDialog.entry;
        const token = ctxRequest.current;
        const request = { sessionId: entry.id, preset };
        setCtxDialog((d) => (d ? Object.assign({}, d, { busy: true, error: '' }) : d));
        Promise.resolve()
          .then(() => setSubagentPermission(request))
          .then((result) => {
            if (ctxRequest.current !== token) return;
            if (!result || result.ok !== true) throw new Error(remoteFailureMessage(result));
            setCtxDialog(null);
            setSaveStatus('权限已更新');
            if (entry.id) refreshCatalog(entry.id);
          })
          .catch((error) => {
            if (ctxRequest.current !== token) return;
            setCtxDialog((d) =>
              d
                ? Object.assign({}, d, {
                    busy: false,
                    error: errorMessageOf(error),
                    acknowledged: false,
                  })
                : d,
            );
          });
      }

      function chooseSubagentPermission(option) {
        if (!ctxDialog || ctxDialog.busy || !option) return;
        if (option.value === currentPermissionOf(ctxDialog.entry.id)) {
          closeContextDialog();
          return;
        }
        if (RISK_PRESETS[option.value]) {
          setCtxDialog((d) =>
            d
              ? Object.assign({}, d, {
                  stage: 'confirm',
                  pendingPreset: option.value,
                  acknowledged: false,
                  error: '',
                })
              : d,
          );
          return;
        }
        applySubagentPermission(option.value);
      }

      function backToContextCatalog() {
        setCtxDialog((d) =>
          d && !d.busy
            ? Object.assign({}, d, {
                stage: 'catalog',
                route: null,
                pendingPreset: null,
                acknowledged: false,
                error: '',
              })
            : d,
        );
      }

      function contextMenuPosition(x, y) {
        const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1024;
        const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 768;
        return {
          left: Math.max(8, Math.min(x, Math.max(8, viewportWidth - 228))) + 'px',
          top: Math.max(8, Math.min(y, Math.max(8, viewportHeight - 148))) + 'px',
        };
      }

      function renderContextOverlay() {
        if (ctxDialog) {
          const entry = ctxDialog.entry;
          const isModel = ctxDialog.kind === 'model';
          const confirmRisk =
            !isModel && ctxDialog.stage === 'confirm'
              ? RISK_PRESETS[ctxDialog.pendingPreset]
              : null;
          const dialogTitle = isModel ? '调整模型' : confirmRisk ? confirmRisk.title : '调整权限';
          const body = [];
          const footer = [];

          if (!ctxDialog.catalog) {
            if (ctxDialog.loading) {
              body.push(
                h(
                  'div',
                  { key: 'loading', className: 'uit-ctxloading', role: 'status' },
                  isModel ? '正在读取模型目录\u2026' : '正在读取可用权限\u2026',
                ),
              );
            } else {
              body.push(
                h(
                  'div',
                  { key: 'load-error', className: 'uit-ctxerror', role: 'alert' },
                  ctxDialog.error || '读取失败，请重试',
                ),
              );
              footer.push(
                h(
                  'button',
                  {
                    key: 'retry',
                    type: 'button',
                    className: 'uit-ctxsecondary',
                    onClick: retryContextDialog,
                  },
                  '重试',
                ),
              );
            }
          } else {
            if (ctxDialog.error) {
              body.push(
                h(
                  'div',
                  { key: 'action-error', className: 'uit-ctxerror', role: 'alert' },
                  ctxDialog.error,
                ),
              );
            }

            if (isModel && ctxDialog.stage === 'effort') {
              const route = ctxDialog.route;
              const current = currentModelOf(entry.id);
              body.push(
                h(
                  'div',
                  { key: 'current', className: 'uit-ctxcurrent' },
                  '当前：' + (current ? modelSelectionLabel(current) : '未记录模型选择'),
                ),
              );
              if (route) {
                const effortOptions = Array.isArray(route.efforts) ? route.efforts : [];
                body.push(
                  h(
                    'div',
                    {
                      key: 'efforts',
                      className: 'uit-ctxsection',
                      role: 'radiogroup',
                      'aria-label': '推理强度',
                    },
                    h(
                      'div',
                      { key: 'label', className: 'uit-ctxsection-label' },
                      '选择推理强度',
                    ),
                    h(
                      'div',
                      { key: 'route', className: 'uit-ctxgroup-name' },
                      route.providerName + ' / ' + route.modelName,
                    ),
                    route.description
                      ? h(
                          'div',
                          { key: 'description', className: 'uit-ctxoption-note' },
                          route.description,
                        )
                      : null,
                    effortOptions.map((item) => {
                      const selected = ctxDialog.effort === item.id;
                      return h(
                        'button',
                        {
                          key: item.id,
                          type: 'button',
                          role: 'radio',
                          'aria-checked': selected,
                          className:
                            'uit-ctxoption' + (selected ? ' uit-ctxoption-selected' : ''),
                          disabled: ctxDialog.busy,
                          onClick: () =>
                            setCtxDialog((d) =>
                              d && !d.busy ? Object.assign({}, d, { effort: item.id }) : d,
                            ),
                        },
                        h(
                          'span',
                          { className: 'uit-ctxoption-head' },
                          h(
                            'span',
                            { className: 'uit-ctxoption-title' },
                            item.name || item.id,
                          ),
                          selected ? h('span', { className: 'uit-ctxpill' }, '已选') : null,
                        ),
                        item.description
                          ? h('span', { className: 'uit-ctxoption-note' }, item.description)
                          : null,
                      );
                    }),
                  ),
                );
                footer.push(
                  h(
                    'button',
                    {
                      key: 'back',
                      type: 'button',
                      className: 'uit-ctxsecondary',
                      disabled: ctxDialog.busy,
                      onClick: backToContextCatalog,
                    },
                    '返回',
                  ),
                  h(
                    'button',
                    {
                      key: 'apply',
                      type: 'button',
                      className: 'uit-ctxprimary',
                      disabled: ctxDialog.busy || !ctxDialog.effort,
                      onClick: () =>
                        applySubagentModel(route.provider, route.model, ctxDialog.effort),
                    },
                    ctxDialog.busy ? '应用中\u2026' : '应用',
                  ),
                );
              } else {
                body.push(
                  h(
                    'div',
                    { key: 'missing-route', className: 'uit-ctxerror' },
                    '没有可用的推理强度信息，请返回重试',
                  ),
                );
                footer.push(
                  h(
                    'button',
                    {
                      key: 'back',
                      type: 'button',
                      className: 'uit-ctxsecondary',
                      onClick: backToContextCatalog,
                    },
                    '返回',
                  ),
                );
              }
            } else if (isModel) {
              const catalog = ctxDialog.catalog;
              const current = currentModelOf(entry.id);
              body.push(
                h(
                  'div',
                  { key: 'current', className: 'uit-ctxcurrent' },
                  '当前：' + (current ? modelSelectionLabel(current) : '未记录模型选择'),
                ),
                h(
                  'div',
                  { key: 'hint', className: 'uit-ctxhint' },
                  '只影响这个子智能体；运行中的任务将在后续回合使用新模型。外部或一次性子智能体可能不支持调整。',
                ),
              );
              const groups = Array.isArray(catalog.groups) ? catalog.groups : [];
              const groupNodes = [];
              let modelCount = 0;
              for (const group of groups) {
                const models = Array.isArray(group.models) ? group.models : [];
                if (models.length === 0) continue;
                modelCount += models.length;
                groupNodes.push(
                  h(
                    'div',
                    { key: 'group-' + group.id, className: 'uit-ctxgroup' },
                    h('div', { className: 'uit-ctxgroup-name' }, group.name || group.id),
                    models.map((model) => {
                      const selected = !!(
                        current &&
                        current.provider === group.id &&
                        current.model === model.id
                      );
                      const efforts =
                        model.reasoning && Array.isArray(model.reasoning.efforts)
                          ? model.reasoning.efforts
                          : [];
                      const note =
                        model.description || (efforts.length > 0 ? '可选择推理强度' : '');
                      const optionChildren = [
                        h(
                          'span',
                          { key: 'head', className: 'uit-ctxoption-head' },
                          h(
                            'span',
                            { key: 'title', className: 'uit-ctxoption-title' },
                            model.name || model.id,
                          ),
                          selected
                            ? h('span', { key: 'current', className: 'uit-ctxpill' }, '当前')
                            : null,
                        ),
                      ];
                      if (note) {
                        optionChildren.push(
                          h('span', { key: 'note', className: 'uit-ctxoption-note' }, note),
                        );
                      }
                      return h(
                        'button',
                        {
                          key: model.id,
                          type: 'button',
                          className:
                            'uit-ctxoption' + (selected ? ' uit-ctxoption-selected' : ''),
                          disabled: ctxDialog.busy,
                          title: model.description || model.name || model.id,
                          onClick: () => chooseSubagentModel(group, model),
                        },
                        optionChildren,
                      );
                    }),
                  ),
                );
              }
              if (modelCount > 0) {
                body.push(
                  h(
                    'div',
                    { key: 'catalog', className: 'uit-ctxsection' },
                    h('div', { key: 'label', className: 'uit-ctxsection-label' }, '选择模型'),
                    groupNodes,
                  ),
                );
                if (Array.isArray(catalog.failures) && catalog.failures.length > 0) {
                  body.push(
                    h(
                      'div',
                      { key: 'failures', className: 'uit-ctxhint' },
                      '部分提供商的模型列表暂不可用，可使用其余模型。',
                    ),
                  );
                }
              } else {
                body.push(
                  h('div', { key: 'empty', className: 'uit-empty' }, '当前没有可用的模型'),
                );
              }
            } else {
              // 权限目录或风险确认
              const options = Array.isArray(ctxDialog.catalog.options)
                ? ctxDialog.catalog.options
                : [];
              if (ctxDialog.stage === 'confirm') {
                const pendingPreset = ctxDialog.pendingPreset;
                const presetOption = options.find((option) => option.value === pendingPreset);
                if (confirmRisk) {
                  body.push(
                    h(
                      'div',
                      { key: 'target', className: 'uit-ctxcurrent' },
                      '目标：' +
                        displayName(entry) +
                        ' \u00B7 ' +
                        (permissionNameOf(presetOption) || currentPermissionName(pendingPreset)),
                    ),
                    h(
                      'div',
                      { key: 'risk', className: 'uit-ctxrisk' },
                      confirmRisk.description,
                    ),
                    h(
                      'label',
                      { key: 'ack', className: 'uit-ctxcheck' },
                      h('input', {
                        type: 'checkbox',
                        checked: ctxDialog.acknowledged,
                        disabled: ctxDialog.busy,
                        onChange: (e) =>
                          setCtxDialog((d) =>
                            d ? Object.assign({}, d, { acknowledged: e.target.checked }) : d,
                          ),
                      }),
                      h('span', null, confirmRisk.acknowledge),
                    ),
                    h(
                      'div',
                      { key: 'hint', className: 'uit-ctxhint' },
                      '确认后仅这个子智能体的权限会改变，你仍可以随时调整为其他模式。',
                    ),
                  );
                  footer.push(
                    h(
                      'button',
                      {
                        key: 'cancel',
                        type: 'button',
                        className: 'uit-ctxsecondary',
                        disabled: ctxDialog.busy,
                        onClick: backToContextCatalog,
                      },
                      '取消',
                    ),
                    h(
                      'button',
                      {
                        key: 'confirm',
                        type: 'button',
                        className: 'uit-ctxprimary',
                        disabled: ctxDialog.busy || !ctxDialog.acknowledged,
                        onClick: () => applySubagentPermission(pendingPreset),
                      },
                      ctxDialog.busy ? '正在应用\u2026' : confirmRisk.enable,
                    ),
                  );
                } else {
                  body.push(
                    h(
                      'div',
                      { key: 'risk-missing', className: 'uit-ctxerror' },
                      '这个权限模式需要风险确认，但当前目录已变化，请返回重试',
                    ),
                  );
                  footer.push(
                    h(
                      'button',
                      {
                        key: 'back',
                        type: 'button',
                        className: 'uit-ctxsecondary',
                        onClick: backToContextCatalog,
                      },
                      '返回',
                    ),
                  );
                }
              } else {
                const currentValue = currentPermissionOf(entry.id);
                body.push(
                  h(
                    'div',
                    { key: 'current', className: 'uit-ctxcurrent' },
                    '当前：' +
                      (currentPermissionName(currentValue) || '未记录权限模式'),
                  ),
                  h(
                  'div',
                  { key: 'hint', className: 'uit-ctxhint' },
                  '只调整这个子智能体的权限；权限只能写入当前仍活动的会话，已关闭的历史会话会被拒绝。',
                  ),
                );
                if (options.length > 0) {
                  body.push(
                    h(
                      'div',
                      { key: 'permissions', className: 'uit-ctxsection' },
                      h(
                        'div',
                        { key: 'label', className: 'uit-ctxsection-label' },
                        '选择权限模式',
                      ),
                      options.map((option) => {
                        const selected = option.value === currentValue;
                        const isAuto = option.value === 'auto';
                        const description = permissionDescriptionOf(option);
                        return h(
                          'button',
                          {
                            key: option.value,
                            type: 'button',
                            className:
                              'uit-ctxoption' + (selected ? ' uit-ctxoption-selected' : ''),
                            disabled: ctxDialog.busy,
                            title: description || permissionNameOf(option),
                            onClick: () => chooseSubagentPermission(option),
                          },
                          h(
                            'span',
                            { className: 'uit-ctxoption-head' },
                            h(
                              'span',
                              { className: 'uit-ctxoption-title' },
                              permissionNameOf(option),
                            ),
                            selected
                              ? h('span', { className: 'uit-ctxpill' }, '当前')
                              : null,
                            isAuto ? h('span', { className: 'uit-ctxpill' }, '实验') : null,
                          ),
                          description
                            ? h('span', { className: 'uit-ctxoption-note' }, description)
                            : null,
                        );
                      }),
                    ),
                  );
                } else {
                  body.push(
                    h(
                      'div',
                      { key: 'empty', className: 'uit-empty' },
                      '当前没有可切换的权限模式',
                    ),
                  );
                }
              }
            }
          }

          // 目录页/加载页/错误页的底部关闭或重试入口；应用与确认页有自己的按钮。
          if (
            ctxDialog.stage === 'catalog' ||
            (!ctxDialog.catalog && ctxDialog.loading)
          ) {
            if (footer.length === 0 || ctxDialog.catalog) {
              footer.push(
                h(
                  'button',
                  {
                    key: 'close',
                    type: 'button',
                    className: 'uit-ctxsecondary',
                    disabled: ctxDialog.busy,
                    onClick: closeContextDialog,
                  },
                  '关闭',
                ),
              );
            }
          }

          return h(
            'div',
            {
              className: 'uit-ctxoverlay uit-ctxoverlay-modal',
              onMouseDown: (e) => {
                if (e.button === 0 && e.target === e.currentTarget) closeContextDialog();
              },
              onContextMenu: (e) => {
                e.preventDefault();
                e.stopPropagation();
              },
            },
            h(
              'div',
              {
                className: 'uit-ctxdialog',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': dialogTitle + '：' + displayName(entry),
                onMouseDown: (e) => e.stopPropagation(),
                onContextMenu: (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                },
              },
              h(
                'div',
                { className: 'uit-ctxdialog-head' },
                h(
                  'div',
                  { className: 'uit-ctxdialog-heading' },
                  h('div', { className: 'uit-ctxdialog-title' }, dialogTitle),
                  h('div', { className: 'uit-ctxdialog-subtitle' }, displayName(entry)),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'uit-ctxdialog-close',
                    title: '关闭 (Esc)',
                    'aria-label': '关闭',
                    autoFocus: true,
                    disabled: ctxDialog.busy,
                    onClick: closeContextDialog,
                  },
                  '\u00D7',
                ),
              ),
              h('div', { className: 'uit-ctxdialog-body' }, body),
              footer.length > 0
                ? h('div', { className: 'uit-ctxdialog-foot' }, footer)
                : null,
            ),
          );
        }

        if (!ctxMenu) return null;
        const menuEntry = entriesById.get(ctxMenu.entry.id) || ctxMenu.entry;
        const currentModel = currentModelOf(menuEntry.id);
        const currentPermission = currentPermissionOf(menuEntry.id);
        return h(
          'div',
          {
            className: 'uit-ctxoverlay',
            onMouseDown: (e) => {
              if (e.button === 0 && e.target === e.currentTarget) setCtxMenu(null);
            },
            onContextMenu: (e) => {
              e.preventDefault();
              e.stopPropagation();
              if (e.target === e.currentTarget) setCtxMenu(null);
            },
          },
          h(
            'div',
            {
              className: 'uit-ctxmenu',
              role: 'menu',
              'aria-label': '子智能体操作',
              style: contextMenuPosition(ctxMenu.x, ctxMenu.y),
              onMouseDown: (e) => e.stopPropagation(),
              onContextMenu: (e) => {
                e.preventDefault();
                e.stopPropagation();
              },
            },
            h('div', { className: 'uit-ctxmenu-title', title: displayName(menuEntry) }, displayName(menuEntry)),
            h(
              'button',
              {
                type: 'button',
                role: 'menuitem',
                className: 'uit-ctxmenuitem',
                autoFocus: true,
                onClick: () => openContextDialog(menuEntry, 'model'),
              },
              h('span', { className: 'uit-ctxmenuitem-label' }, '调整模型'),
              h(
                'span',
                { className: 'uit-ctxmenuitem-sub' },
                currentModel ? modelSelectionLabel(currentModel) : '选择模型',
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                role: 'menuitem',
                className: 'uit-ctxmenuitem',
                onClick: () => openContextDialog(menuEntry, 'permission'),
              },
              h('span', { className: 'uit-ctxmenuitem-label' }, '调整权限'),
              h(
                'span',
                { className: 'uit-ctxmenuitem-sub' },
                currentPermission
                  ? '当前：' + currentPermissionName(currentPermission)
                  : '设置权限',
              ),
            ),
          ),
        );
      }

      const built = buildSections();

      let totalYuan = 0;
      let hasAnyCost = false;
      for (const e of entries) {
        const s = summaries[e.id];
        const c = shownCostOf(s);
        if (c != null) {
          totalYuan += c;
          hasAnyCost = true;
        }
      }

      const contextOverlay = renderContextOverlay();

      return h(
        'div',
        { className: 'uit-tree' },
        h('style', null, PANEL_CSS),
        h(
          'div',
          { className: 'uit-header', ref: headerRef },
          h('span', { className: 'uit-title' }, '子智能体'),
          h(
            'span',
            { className: 'uit-count' },
            entries.length + ' 个' + (runningCount > 0 ? ' \u00B7 ' + runningCount + ' 运行中' : ''),
          ),
          hasAnyCost
            ? h('span', { className: 'uit-total', title: '全部子智能体参考费用合计(单价 \u00D7 tokens)' }, '合计 ' + formatCost(totalYuan))
            : null,
          h(
            'div',
            { className: 'uit-pricebox', title: '自定义参考单价(元/百万 tokens),回车或失焦保存' },
            h('input', {
              className: 'uit-priceinput',
              type: 'number',
              min: '0.001',
              step: '0.1',
              value: priceInput !== '' ? priceInput : String(currentPrice(prefs)),
              placeholder: String(currentPrice(prefs)),
              onChange: (e) => setPriceInput(e.target.value),
              onBlur: () => commitPrice(),
              onKeyDown: (e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitPrice();
                }
                if (e.key === 'Escape') setPriceInput('');
              },
            }),
            h('span', { className: 'uit-priceunit' }, '元/百万'),
          ),
          h('span', { className: 'uit-status' }, saveStatus),
          h(
            'button',
            {
              className: 'uit-addgroup',
              title: '新建分组(可拖智能体进入)',
              onClick: () => {
                setCreatingGroup(true);
                setNewGroupName('');
              },
            },
            '+ 分组',
          ),
          h(
            'button',
            {
              className: 'uit-refresh',
              title: '刷新',
              onClick: () => {
                if (sessionId) refreshCatalog(sessionId);
              },
            },
            '\u27F3',
          ),
        ),
        creatingGroup
          ? h(
              'form',
              {
                className: 'uit-editform uit-createform',
                onClick: (e) => e.stopPropagation(),
                onSubmit: (e) => {
                  e.preventDefault();
                  createGroup();
                },
              },
              h('input', {
                className: 'uit-editinput',
                type: 'text',
                value: newGroupName,
                placeholder: '分组名称,例如:前端任务',
                autoFocus: true,
                onChange: (e) => setNewGroupName(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === 'Escape') setCreatingGroup(false);
                },
              }),
              h('button', { type: 'submit', className: 'uit-editok' }, '创建'),
              h('button', { type: 'button', className: 'uit-editcancel', onClick: () => setCreatingGroup(false) }, '取消'),
            )
          : null,
        state === 'error'
          ? h('div', { className: 'uit-error' }, '加载失败,点击上方刷新重试')
          : entries.length === 0
            ? h('div', { className: 'uit-empty' }, '当前会话没有子智能体')
            : h(
                'div',
                { className: 'uit-list' },
                built.map((section) =>
                  section.kind === 'group'
                    ? renderGroupSection(section)
                    : renderAgentRow(entriesById.get(section.id), 0, sessionId, null),
                ),
              ),
        contextOverlay ? createPortal(contextOverlay, document.body) : null,
      );
    }

    // 子智能体侧栏对话标签页的标题芯片:优先显示自定义名,否则回退官方默认标题
    function SubagentTabTitle(props) {
      const useTabInfo = props.useTabInfo;
      const useSessions = props.useSessions;
      const [prefs, setPrefsLocal] = useState(() => prefsStore);
      useEffect(() => {
        ensurePrefsLoaded();
        return subscribePrefs(() => setPrefsLocal(prefsStore));
      }, []);
      const { tab } = useTabInfo();
      const summaries = useSessions((s) => s.byId);
      const childId = parseSubagentChatChild(tab.contentId);
      const alias = childId ? prefs.names[childId] : undefined;
      let label = '智能体';
      if (childId) {
        if (alias) {
          label = prefs.pending[childId] ? alias + '-重启有效' : alias;
        } else {
          const summary = summaries[childId];
          label =
            (summary && summary.projectionValues && summary.projectionValues.subagent && summary.projectionValues.subagent.label) ||
            (summary && (summary.displayTitle || summary.title)) ||
            childId;
        }
      }
      return h('span', { className: 'uit-tabtitle' }, label);
    }

    // 主会话顶部栏右侧:主 Agent 自身费用(注册到 conversation.session.header.utilities,
    // 即「标准模式/创造模式」所在的会话头部栏右端)
    function MainSessionCost(props) {
      const sessionId = props.sessionId;
      const useSessions = props.useSessions;
      const summaries = useSessions((s) => s.byId);
      const [prefs, setPrefsLocal] = useState(() => prefsStore);
      useEffect(() => {
        ensurePrefsLoaded();
        return subscribePrefs(() => setPrefsLocal(prefsStore));
      }, []);
      const summary = summaries[sessionId];
      if (!summary || !summary.projectionValues) return null;
      const yuan = costOfUsage(summary.projectionValues.tokenUsage, currentPrice(prefs));
      if (yuan == null) return null;
      return h(
        'span',
        {
          className: 'uit-main-cost',
          title: '主 Agent 参考费用:单价 \u00D7 tokens(单价可在智能体面板修改)',
        },
        formatCost(yuan),
      );
    }

    return {
      inject: [
        'slots',
        'sessions',
        'uiWorkspace',
        'remote',
        'remote:models',
        'remote:subagents',
        'remote:permissionPresets',
      ],
      apply(ctx) {
        // 主会话头部栏右侧:主 Agent 费用
        ctx.effect(() => ctx.slots.inject(
          'conversation.session.header.utilities',
          () => ctx.slots.register(
            { name: 'conversation.session.header.utilities', id: 'ui-tweaks-cost', order: 100, label: '费用' },
            MainSessionCost,
          ),
        ), 'ui-tweaks: main session cost');
        // 全局 CSS:加大子智能体下拉树点击区 + 右侧栏文字清晰度
        ctx.effect(() => {
          const el = document.createElement('style');
          el.setAttribute('data-ui-tweaks', '');
          el.textContent = GLOBAL_CSS;
          document.head.appendChild(el);
          return () => {
            el.remove();
          };
        }, 'ui-tweaks: global css');
        // 右侧栏顶部标签栏:滚轮上下时左右滑,不依赖 Shift。
        ctx.effect(() => installRightbarTabWheelScroll(), 'ui-tweaks: rightbar tab wheel scroll');

        // 右侧栏「智能体」标签页:类型注册 + 面板主体 + 指南页入口
        ctx.inject(['sidebarRightTabs', 'sidebarRight'], (scope) => {
          // 文件跳转:第 1 个分栏点文件 → 第 2 个分栏打开(侧边栏最多 2 个分栏,官方已限)
          scope.effect(() => installFilePaneRedirect(scope), 'ui-tweaks: file pane redirect');

          scope.effect(() => scope.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            priority: 'extension',
            title: () => '智能体',
            guide: [
              {
                id: 'agents',
                order: 10,
                title: () => '智能体树',
                description: () => '常驻查看全部子智能体,支持拖拽排序、改名与分组',
              },
            ],
          }), 'ui-tweaks: tab type');

          scope.effect(() => scope.slots.inject(
            'sidebar.right.pane.tab',
            () => scope.slots.register(
              { name: 'sidebar.right.pane.tab', key: TAB_ID },
              (props) => h(AgentTreeTab, Object.assign({}, props, {
                openChild: (entry) => {
                  if (!props.sessionId) return;
                  scope.uiWorkspace.openSession({
                    parentSessionId: props.sessionId,
                    childSessionId: entry.id,
                    mode: entry.mode,
                  });
                },
                openChildAside: (entry) => {
                  if (!props.sessionId) return;
                  scope.sidebarRight.openResource(subagentChatAddress({
                    parentSessionId: props.sessionId,
                    childSessionId: entry.id,
                    mode: entry.mode,
                  }), {
                    kind: 'subagentchat',
                  });
                },
                refreshCatalog: (id) => {
                  void scope.sessions.refreshProjections(id);
                },
                openDutyFile: (entry, link) => {
                  openDutyLink(scope, props.sessionId, link);
                },
                listModels: () => scope.remote.models.catalog(),
                selectSubagentModel: (request) => scope.remote.subagents.selectModelByUser(request),
                listPermissions: () => scope.remote.permissionPresets.catalog(),
                setSubagentPermission: (request) => scope.remote.permissionPresets.set(request),
              })),
            ),
          ), 'ui-tweaks: tab body');

          // 子智能体对话标签页的标题芯片:用自定义名(含「-重启有效」标记)同步替换默认标题
          scope.effect(() => scope.slots.inject(
            'sidebar.right.pane.tab.title',
            () => scope.slots.register(
              { name: 'sidebar.right.pane.tab.title', key: '@deepseek-ai/dsh-client-ui-subagent' },
              SubagentTabTitle,
            ),
          ), 'ui-tweaks: subagent tab title');
        });
      },
    };
  },
});
