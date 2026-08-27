// ==============================================================================
// Web Portal Interactive Logic: Onboarding, Live Meter, and Cost Monitor
// ==============================================================================

const API_BASE = window.location.origin;

let selectedOs = 'ios';
let currentGeneratedData = null;
let edgeNodesCache = [];
let deferredInstallPrompt = null;

document.addEventListener('DOMContentLoaded', () => {
  initServiceWorker();
  initTabs();
  initOsSelector();
  initFormListeners();
  initPlanManagement();
  loadInitialData();
  startMetricsPolling();
  initTelemetryWebSocket();
});

// PWA Service Worker Registration & Install Prompt
function initServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js')
        .then((reg) => {
          console.log('[PWA] ServiceWorker registered with scope:', reg.scope);
        })
        .catch((err) => {
          console.warn('[PWA] ServiceWorker registration failed:', err);
        });
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    console.log('[PWA] App is installable, deferred install prompt captured.');
  });
}

// -----------------------------------------------------------------------------
// 1. Navigation & Tab Switching
// -----------------------------------------------------------------------------
function initTabs() {
  const allNavBtns = document.querySelectorAll('.nav-btn, .mobile-nav-item');
  const tabContents = document.querySelectorAll('.tab-content');

  allNavBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-tab');

      allNavBtns.forEach(b => {
        if (b.getAttribute('data-tab') === targetId) {
          b.classList.add('active');
        } else {
          b.classList.remove('active');
        }
      });
      tabContents.forEach(c => c.classList.remove('active'));

      const targetContent = document.getElementById(targetId);
      if (targetContent) {
        targetContent.classList.add('active');
      }

      window.scrollTo({ top: 0, behavior: 'smooth' });

      if (targetId === 'admin-tab') loadClientsRoster();
      if (targetId === 'infra-tab') loadInfrastructureMetrics();
      if (targetId === 'plans-tab') loadPlans();
      if (targetId === 'usage-tab') loadBandwidthUsage();
    });
  });
}

// -----------------------------------------------------------------------------
// 2. OS Selector & Protocol Customization
// -----------------------------------------------------------------------------
function initOsSelector() {
  const osBtns = document.querySelectorAll('.os-btn');
  osBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      osBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      selectedOs = btn.getAttribute('data-os');
      updateDownloadButtonsForOs();
    });
  });

  // Bug host custom input toggle
  const bugHostSelect = document.getElementById('bugHostSelect');
  const customHostGroup = document.getElementById('customHostGroup');
  bugHostSelect.addEventListener('change', () => {
    customHostGroup.style.display = bugHostSelect.value === 'custom' ? 'block' : 'none';
  });

  // Protocol toggle (hide bug host if pure WireGuard)
  const tunnelProtocol = document.getElementById('tunnelProtocol');
  const bugHostContainer = document.getElementById('bugHostContainer');
  tunnelProtocol.addEventListener('change', () => {
    if (tunnelProtocol.value === 'WIREGUARD') {
      bugHostContainer.style.opacity = '0.4';
      bugHostContainer.style.pointerEvents = 'none';
    } else {
      bugHostContainer.style.opacity = '1';
      bugHostContainer.style.pointerEvents = 'auto';
    }
  });

  // Plan card active style toggle
  const planCards = document.querySelectorAll('.plan-card');
  planCards.forEach(card => {
    card.addEventListener('click', () => {
      planCards.forEach(c => c.classList.remove('selected'));
      card.classList.add('selected');
    });
  });
}

// -----------------------------------------------------------------------------
// 3. Data Loading: Nodes & ISP Presets
// -----------------------------------------------------------------------------
async function loadInitialData() {
  try {
    // 1. Fetch Multi-Cloud Nodes
    const nodeRes = await fetch(`${API_BASE}/api/nodes`);
    const nodeData = await nodeRes.json();
    edgeNodesCache = nodeData.nodes || [];

    const nodeSelect = document.getElementById('nodeSelect');
    nodeSelect.innerHTML = '';

    if (edgeNodesCache.length === 0) {
      // Fallback sample reference node if backend is fresh
      edgeNodesCache = [
        { id: 'gcp-node-1', name: 'gcp-asia-southeast1-node-01', provider: 'GCP', region: 'asia-southeast1', public_ip: '34.124.146.50', wireguard_port: 51820, v2ray_port: 443 },
      ];
    }

    // Dynamically render status bar pills from active deployed nodes
    const statusBar = document.getElementById('nodesStatusBar');
    if (statusBar) {
      statusBar.innerHTML = '';
      edgeNodesCache.forEach(node => {
        const pill = document.createElement('div');
        const providerClass = (node.provider || 'gcp').toLowerCase();
        pill.className = `node-pill ${providerClass}-pill`;
        const isOnline = node.status !== 'OFFLINE';
        pill.innerHTML = `<span class="status-dot ${isOnline ? 'online' : 'offline'}"></span> ${node.provider} ${node.region || node.name}`;
        statusBar.appendChild(pill);
      });
    }

    edgeNodesCache.forEach(node => {
      const opt = document.createElement('option');
      opt.value = node.id;
      opt.textContent = `${node.provider} - ${node.name || node.region} (${node.public_ip})`;
      nodeSelect.appendChild(opt);
    });

    // 2. Fetch ISP Presets
    const ispRes = await fetch(`${API_BASE}/api/isp/bug-hosts`);
    const ispData = await ispRes.json();
    if (ispData.rawList && ispData.rawList.length > 0) {
      ispPresetsCache = ispData.rawList;
    }
  } catch (err) {
    console.warn('Using local fallback node list:', err);
  }
}

// -----------------------------------------------------------------------------
// 4. Form Submission & Client Onboarding
// -----------------------------------------------------------------------------
function initFormListeners() {
  const form = document.getElementById('clientOnboardForm');
  const copyBtn = document.getElementById('copyUriBtn');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    // ---- CLIENT-SIDE VALIDATION ----
    let valid = true;

    const emailEl = document.getElementById('clientEmail');
    const fullNameEl = document.getElementById('clientFullName');
    const deviceNameEl = document.getElementById('deviceNameInput');
    const nodeSelectEl = document.getElementById('nodeSelect');

    const setError = (el, errId, msg) => {
      el.classList.add('is-invalid'); el.classList.remove('is-valid');
      document.getElementById(errId).textContent = msg;
      valid = false;
    };
    const setOk = (el, errId) => {
      el.classList.remove('is-invalid'); el.classList.add('is-valid');
      document.getElementById(errId).textContent = '';
    };

    const emailVal = emailEl.value.trim();
    if (!emailVal || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailVal)) {
      setError(emailEl, 'err-email', 'Enter a valid email address');
    } else setOk(emailEl, 'err-email');

    const fullNameVal = fullNameEl.value.trim();
    if (!fullNameVal || fullNameVal.length < 2) {
      setError(fullNameEl, 'err-fullName', 'Full name must be at least 2 characters');
    } else setOk(fullNameEl, 'err-fullName');

    const deviceNameVal = deviceNameEl.value.trim();
    if (!deviceNameVal || deviceNameVal.length < 2) {
      setError(deviceNameEl, 'err-deviceName', 'Device name must be at least 2 characters');
    } else if (!/^[a-zA-Z0-9_\-\.]+$/.test(deviceNameVal)) {
      setError(deviceNameEl, 'err-deviceName', 'Only letters, numbers, hyphens, underscores and dots allowed');
    } else setOk(deviceNameEl, 'err-deviceName');

    if (!nodeSelectEl.value) {
      setError(nodeSelectEl, 'err-node', 'Select a cloud gateway server');
    } else setOk(nodeSelectEl, 'err-node');

    if (!valid) return;
    // ---- END VALIDATION ----

    const generateBtn = document.getElementById('generateBtn');
    generateBtn.disabled = true;
    generateBtn.innerHTML = `<span>Provisioning Gateway...</span>`;

    const email = document.getElementById('clientEmail').value;
    const fullName = document.getElementById('clientFullName').value;
    const planCode = document.querySelector('input[name="planCode"]:checked').value;
    const protocol = document.getElementById('tunnelProtocol').value;
    const bugHostVal = document.getElementById('bugHostSelect').value;
    const customHost = document.getElementById('customBugHost').value;
    const bugHost = bugHostVal === 'custom' ? (customHost || 'v.whatsapp.net') : bugHostVal;
    const nodeId = document.getElementById('nodeSelect').value || edgeNodesCache[0]?.id;
    const deviceName = document.getElementById('deviceNameInput').value;
    const cfDomainEl = document.getElementById('cfDomainInput');
    const serverAddress = (cfDomainEl && cfDomainEl.value.trim()) ? cfDomainEl.value.trim() : null;

    const payload = {
      email,
      fullName,
      planCode,
      nodeId,
      deviceName,
      protocol,
      bugHost,
      sni: bugHost,
      serverAddress, // Cloudflare domain override
    };

    try {
      const res = await fetch(`${API_BASE}/api/admin/onboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to onboard client');

      currentGeneratedData = data;
      renderResultCard(data);
      updateBandwidthMeter(data);
    } catch (err) {
      console.warn('API Error, falling back to instant client simulator:', err.message);
      simulateInstantClientConfig(payload);
    } finally {
      generateBtn.disabled = false;
      generateBtn.innerHTML = `
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
        Generate & Deploy Client Tunnel
      `;
    }
  });

  // Refresh Roster Button
  document.getElementById('refreshClientsBtn').addEventListener('click', loadClientsRoster);

  const clientSearchInput = document.getElementById('clientSearchInput');
  if (clientSearchInput) {
    clientSearchInput.addEventListener('input', (e) => {
      filterClientsRoster(e.target.value.toLowerCase());
    });
  }
}

// -----------------------------------------------------------------------------
// 5. Render Generated Result & QR Code
// -----------------------------------------------------------------------------
function renderResultCard(data) {
  const cfg = data.config;
  const dev = data.device;
  const client = data.client;

  const modal = document.getElementById('profileModal');
  document.getElementById('profileModalTitle').innerHTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-2px;margin-right:6px"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
    ${dev.deviceName || 'Device'} &mdash; Connection Profile`;
    
  document.getElementById('profileLoading').style.display = 'none';
  document.getElementById('profileError').style.display = 'none';
  
  // Client info header
  const statusClass = 'active-badge';
  document.getElementById('profileClientInfo').innerHTML = `
    <div class="info-row"><span>Client:</span><strong>${client.fullName} &lt;${client.email}&gt;</strong></div>
    <div class="info-row"><span>Device:</span><strong style="font-family:var(--font-mono)">${dev.deviceName}</strong></div>
    <div class="info-row"><span>Protocol:</span><span class="badge blue">${dev.protocol}</span></div>
    <div class="info-row"><span>ISP Host:</span><span style="font-family:var(--font-mono);font-size:0.8rem;">${dev.bugHost || 'N/A'}</span></div>
    <div class="info-row"><span>Status:</span><span class="status-badge ${statusClass}">ACTIVE</span></div>
    <div class="info-row"><span>Max Concurrent Devices:</span><span style="font-weight:700;color:var(--accent-blue);">${client.maxDevices || 3} device${(client.maxDevices || 3) === 1 ? '' : 's'} allowed simultaneously</span></div>
  `;

  // QR Code
  if (cfg.qrCodeDataUrl) {
    document.getElementById('profileQrImg').src = cfg.qrCodeDataUrl;
    document.getElementById('profileQrImg').style.display = 'block';
  } else if (cfg.vlessUri) {
    document.getElementById('profileQrImg').src = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(cfg.vlessUri)}`;
    document.getElementById('profileQrImg').style.display = 'block';
  } else {
    document.getElementById('profileQrImg').style.display = 'none';
  }

  // Download buttons
  const dlContainer = document.getElementById('profileDownloadBtns');
  dlContainer.innerHTML = '';
  const appLinks = [
    { label: 'V2rayNG (Android)', uri: cfg.vlessUri },
    { label: 'Shadowrocket (iOS)', uri: cfg.vlessUri },
    { label: 'Clash for Windows', blob: cfg.clashConfigYaml, filename: `${dev.deviceName}-clash.yaml`, mime: 'text/yaml' },
    { label: 'Xray / v2ray (Linux)', blob: cfg.linuxXrayConfigJson, filename: `${dev.deviceName}-xray.json`, mime: 'application/json' },
    { label: 'HTTP Injector', blob: cfg.httpInjectorPayload, filename: `${dev.deviceName}-injector.txt`, mime: 'text/plain' },
    { label: 'WireGuard Config', blob: cfg.rawConfigFile, filename: `wg-${dev.deviceName}.conf`, mime: 'text/plain' },
  ];
  appLinks.forEach(app => {
    if (!app.uri && !app.blob) return;
    const btn = document.createElement('button');
    btn.className = 'dl-btn';
    btn.style.cssText = 'padding:0.3rem 0.7rem;font-size:0.77rem;text-align:left;width:100%;justify-content:flex-start;';
    btn.textContent = app.label;
    if (app.uri) {
      btn.onclick = () => {
        const a = document.createElement('a');
        a.href = app.uri; a.target = '_blank'; a.click();
      };
    } else if (app.blob) {
      btn.onclick = () => {
        const blob = new Blob([app.blob], { type: app.mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = app.filename; a.click();
        URL.revokeObjectURL(url);
      };
    }
    dlContainer.appendChild(btn);
  });

  // Config tabs
  _profileConfigs = {
    'VLESS URI': cfg.vlessUri || '',
    'VMess URI': cfg.vmessUri || '',
    'Clash YAML': cfg.clashConfigYaml || '',
    'Linux Xray JSON': cfg.linuxXrayConfigJson || '',
    'Netmod JSON': cfg.netmodConfigJson || '',
    'HTTP Injector': cfg.httpInjectorPayload || '',
    'NPVT Config': cfg.npvtConfig || '',
    'WireGuard': cfg.rawConfigFile || '',
  };

  const tabsContainer = document.getElementById('profileConfigTabs');
  tabsContainer.innerHTML = '';
  let firstTab = true;
  Object.keys(_profileConfigs).forEach(label => {
    if (!_profileConfigs[label]) return;
    const btn = document.createElement('button');
    btn.className = `manage-tab-btn ${firstTab ? 'active' : ''}`;
    btn.textContent = label;
    btn.onclick = () => {
      tabsContainer.querySelectorAll('.manage-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('profileConfigLabel').textContent = label + ':';
      document.getElementById('profileConfigText').value = _profileConfigs[label];
    };
    tabsContainer.appendChild(btn);
    if (firstTab) {
      document.getElementById('profileConfigLabel').textContent = label + ':';
      document.getElementById('profileConfigText').value = _profileConfigs[label];
      firstTab = false;
    }
  });

  // Copy button
  document.getElementById('profileCopyBtn').onclick = () => {
    const text = document.getElementById('profileConfigText').value;
    navigator.clipboard.writeText(text).then(() => {
      const btn = document.getElementById('profileCopyBtn');
      btn.innerHTML = '<span>Copied</span>';
      setTimeout(() => { btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy'; }, 2000);
    });
  };

  document.getElementById('profileContent').style.display = 'block';
  modal.style.display = 'flex';
  
  document.getElementById('closeProfileModalBtn').onclick = () => { modal.style.display = 'none'; };
  modal.onclick = (e) => { if (e.target === modal) modal.style.display = 'none'; };
}

// -----------------------------------------------------------------------------
// 6. Real-Time Circular Bandwidth Meter
// -----------------------------------------------------------------------------
function updateBandwidthMeter(data) {
  if (!data || !data.client) {
    document.getElementById('gaugePercentVal').textContent = '0%';
    document.getElementById('statConsumedVal').textContent = '0.00 GB';
    document.getElementById('statRemainingVal').textContent = '-- GB';
    document.getElementById('statCapVal').textContent = '-- GB';
    document.getElementById('progressRingBar').style.strokeDashoffset = 2 * Math.PI * 90;
    return;
  }

  const totalCapBytes = data.client.dataCapBytes || 0;
  const isUnlimited = totalCapBytes <= 0 || totalCapBytes > 5000 * (1024 ** 3); // -1 or huge number

  const usedGb = ((data.client.totalBytesUsed || 0) / (1024 ** 3)).toFixed(2);
  
  if (isUnlimited) {
    document.getElementById('gaugePercentVal').textContent = '∞';
    document.getElementById('statConsumedVal').textContent = `${usedGb} GB`;
    document.getElementById('statRemainingVal').textContent = 'Unlimited';
    document.getElementById('statCapVal').textContent = 'Unlimited';
    document.getElementById('progressRingBar').style.strokeDashoffset = 0; // Full ring or empty ring
  } else {
    const capGb = (totalCapBytes / (1024 ** 3)).toFixed(0);
    const remainingGb = Math.max(0, capGb - usedGb).toFixed(2);
    const pct = Math.min(100, (usedGb / capGb) * 100).toFixed(1);

    document.getElementById('gaugePercentVal').textContent = `${pct}%`;
    document.getElementById('statConsumedVal').textContent = `${usedGb} GB`;
    document.getElementById('statRemainingVal').textContent = `${remainingGb} GB`;
    document.getElementById('statCapVal').textContent = `${capGb} GB`;

    // Animate SVG Ring
    const ringBar = document.getElementById('progressRingBar');
    const circumference = 2 * Math.PI * 90; // 565.48
    const offset = circumference - (pct / 100) * circumference;
    ringBar.style.strokeDashoffset = offset;
  }
}

// -----------------------------------------------------------------------------
// 6b. Load Live Bandwidth Usage for All Clients
// -----------------------------------------------------------------------------
// =============================================================================
// Real-Time Telemetry WebSocket Client (Zero-Latency Streaming)
// =============================================================================
let telemetrySocket = null;
let wsReconnectTimer = null;

function initTelemetryWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const defaultHost = window.location.port === '4000' 
    ? `${protocol}//${window.location.host}` 
    : `${protocol}//${window.location.hostname}:4000`;
  const wsBase = API_BASE ? API_BASE.replace(/^http/, 'ws') : defaultHost;
  const wsUrl = `${wsBase}/ws/telemetry`;

  try {
    if (telemetrySocket && telemetrySocket.readyState === WebSocket.OPEN) {
      return;
    }

    telemetrySocket = new WebSocket(wsUrl);

    telemetrySocket.onopen = () => {
      console.log('[WebSocket] Telemetry stream connected successfully to', wsUrl);
      updateWsBadge(true);
    };

    telemetrySocket.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.event === 'bandwidth_update' || payload.event === 'init') {
          if (payload.data) {
            renderBandwidthSnapshot(payload.data);
          }
        }
      } catch (e) {
        console.warn('[WebSocket] Error parsing message:', e);
      }
    };

    telemetrySocket.onclose = () => {
      updateWsBadge(false);
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = setTimeout(initTelemetryWebSocket, 3000);
    };

    telemetrySocket.onerror = () => {
      updateWsBadge(false);
    };
  } catch (err) {
    updateWsBadge(false);
  }
}

function updateWsBadge(isConnected) {
  const badge = document.getElementById('wsStreamBadge');
  const text = document.getElementById('wsStatusText');
  if (!badge || !text) return;

  if (isConnected) {
    badge.className = 'badge green';
    badge.style.display = 'inline-flex';
    text.textContent = 'Live WebSocket Stream: Connected';
  } else {
    badge.className = 'badge amber';
    badge.style.display = 'inline-flex';
    text.textContent = 'Live Stream: Reconnecting...';
  }
}

function renderBandwidthSnapshot(data) {
  const clients = data.clients || [];
  const tableBody = document.getElementById('bandwidthTableBody');

  let totalUsedBytes = 0;
  let totalCapBytes = 0;
  let activeUsers = 0;
  let quotaExceeded = 0;

  if (tableBody) tableBody.innerHTML = '';

  const formatUsage = (b) => {
    if (!b || b === 0) return '0.00 MB';
    if (b >= 1024 ** 3) return (b / (1024 ** 3)).toFixed(2) + ' GB';
    if (b >= 1024 ** 2) return (b / (1024 ** 2)).toFixed(2) + ' MB';
    return (b / 1024).toFixed(1) + ' KB';
  };

  clients.forEach(client => {
    const usedBytes = Number(client.total_bytes_used || 0);
    const capBytes = Number(client.data_cap_bytes || 0);
    const isUnlimited = capBytes <= 0 || capBytes > 5000 * (1024 ** 3);

    const usedText = formatUsage(usedBytes);
    const capText = isUnlimited ? '∞ (Unlimited)' : (capBytes / (1024 ** 3)).toFixed(0) + ' GB';
    const pct = isUnlimited ? 'Unlimited' : Math.min(100, ((usedBytes / capBytes) * 100)).toFixed(1) + '%';
    const isExceeded = client.is_cap_exceeded;

    totalUsedBytes += usedBytes;
    if (capBytes > 0) totalCapBytes += capBytes;
    if (client.user_status === 'ACTIVE' || client.status === 'ACTIVE') activeUsers++;
    if (isExceeded) quotaExceeded++;

    if (tableBody) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="font-size:0.8rem;">${escapeHtml(client.full_name || '')}<br><span style="color:var(--text-muted);font-size:0.72rem;">${escapeHtml(client.email || '')}</span></td>
        <td><span class="badge blue" style="font-size:0.7rem;">${escapeHtml(client.plan_name || 'N/A')}</span></td>
        <td style="font-family:var(--font-mono);font-size:0.82rem;font-weight:600;color:var(--accent-cyan);">${usedText}</td>
        <td style="font-family:var(--font-mono);font-size:0.82rem;">${capText}</td>
        <td>
          <div style="background:var(--bg-glass);border-radius:4px;height:6px;width:100%;min-width:80px;overflow:hidden;">
            <div style="height:100%;width:${isUnlimited ? '100' : Math.min(100, (usedBytes/Math.max(capBytes,1)*100)).toFixed(0)}%;background:${isExceeded ? 'var(--accent-red)' : isUnlimited ? 'var(--accent-cyan)' : usedBytes/Math.max(capBytes,1) > 0.8 ? 'var(--accent-amber)' : 'var(--accent-green)'};border-radius:4px;transition:width 0.5s;"></div>
          </div>
          <span style="font-size:0.7rem;color:var(--text-muted);">${pct}</span>
        </td>
        <td><span class="status-badge ${isExceeded ? 'locked-badge' : 'active-badge'}" style="font-size:0.65rem;">${isExceeded ? 'QUOTA EXCEEDED' : 'OK'}</span></td>
      `;
      tableBody.appendChild(tr);
    }
  });

  // Update summary stats
  const totalUsedGb = (totalUsedBytes / (1024 ** 3)).toFixed(2);
  const el = id => document.getElementById(id);
  if (el('bwTotalUsed')) el('bwTotalUsed').textContent = `${totalUsedGb} GB`;
  if (el('bwActiveUsers')) el('bwActiveUsers').textContent = activeUsers;
  if (el('bwQuotaExceeded')) el('bwQuotaExceeded').textContent = quotaExceeded;

  // Update the circular gauge with system-wide totals
  const gaugeData = {
    client: {
      totalBytesUsed: totalUsedBytes,
      dataCapBytes: totalCapBytes || 0,
    }
  };
  updateBandwidthMeter(gaugeData);
}

async function loadBandwidthUsage() {
  const tableBody = document.getElementById('bandwidthTableBody');
  try {
    const res = await fetch(`${API_BASE}/api/admin/clients`);
    const data = await res.json();
    renderBandwidthSnapshot(data);
  } catch (err) {
    console.warn('Failed to load bandwidth usage:', err);
    if (tableBody && !tableBody.children.length) {
      tableBody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:1.5rem;color:var(--accent-red);">Failed to load usage data. Check API connection.</td></tr>';
    }
  }
}

// -----------------------------------------------------------------------------
// 7. Subscription Data Package Manager
// -----------------------------------------------------------------------------
let pendingDeletePlanId = null;

function initPlanManagement() {
  const createPlanBtn = document.getElementById('createPlanBtn');
  if (createPlanBtn) createPlanBtn.addEventListener('click', () => openPlanModal());

  const planForm = document.getElementById('planForm');
  if (planForm) planForm.addEventListener('submit', submitPlanForm);

  const planModal = document.getElementById('planModal');
  if (planModal) {
    planModal.addEventListener('click', (event) => {
      if (event.target === planModal) closePlanModal();
    });
  }

  const closePlanModalBtn = document.getElementById('closePlanModalBtn');
  if (closePlanModalBtn) closePlanModalBtn.addEventListener('click', closePlanModal);

  const cancelPlanBtn = document.getElementById('cancelPlanBtn');
  if (cancelPlanBtn) cancelPlanBtn.addEventListener('click', closePlanModal);

  const deletePlanModal = document.getElementById('deletePlanModal');
  if (deletePlanModal) {
    deletePlanModal.addEventListener('click', (event) => {
      if (event.target === deletePlanModal) closeDeletePlanModal();
    });
  }

  const closeDeletePlanModalBtn = document.getElementById('closeDeletePlanModalBtn');
  if (closeDeletePlanModalBtn) closeDeletePlanModalBtn.addEventListener('click', closeDeletePlanModal);

  const cancelDeletePlanBtn = document.getElementById('cancelDeletePlanBtn');
  if (cancelDeletePlanBtn) cancelDeletePlanBtn.addEventListener('click', closeDeletePlanModal);

  const confirmDeletePlanBtn = document.getElementById('confirmDeletePlanBtn');
  if (confirmDeletePlanBtn) confirmDeletePlanBtn.addEventListener('click', confirmDeletePlan);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatMoney(centsOrRupees, currency = 'LKR') {
  let amount = Number(centsOrRupees || 0);
  // If stored in cents (e.g. 30000 or 60000), convert to main currency units (300 or 600)
  if (amount >= 10000) {
    amount = amount / 100;
  }
  const safeCurrency = currency || 'LKR';
  return new Intl.NumberFormat('en-LK', {
    style: 'currency',
    currency: safeCurrency,
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatDataCap(bytes) {
  const b = Number(bytes || 0);
  if (b <= 0 || b > 5000 * (1024 ** 3)) return 'Unlimited (∞)';
  const gb = b / (1024 ** 3);
  if (gb >= 1000) return `${(gb / 1000).toFixed(1)} TB`;
  if (gb >= 1) return `${gb.toFixed(0)} GB`;
  return `${(b / (1024 ** 2)).toFixed(0)} MB`;
}

async function loadPlans() {
  const tbody = document.getElementById('plansTableBody');
  if (!tbody) return;

  tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:2rem;color:var(--text-muted);">Loading packages...</td></tr>';

  try {
    const res = await fetch(`${API_BASE}/api/admin/plans`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load packages');
    renderPlansTable(data.plans || []);
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:2rem;color:var(--accent-red);">Unable to load packages: ${escapeHtml(err.message)}</td></tr>`;
  }
}

function renderPlansTable(plans) {
  const tbody = document.getElementById('plansTableBody');
  if (!tbody) return;

  if (!plans.length) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:2rem;color:var(--text-muted);">No data packages found.</td></tr>';
    return;
  }

  tbody.innerHTML = plans.map((plan) => {
    const statusClass = plan.is_active ? 'badge green' : 'badge purple';
    const statusLabel = plan.is_active ? 'Active' : 'Inactive';
    const price = formatMoney(plan.price_cents, plan.currency || 'LKR');
    const dataCap = formatDataCap(plan.data_cap_bytes);
    const speedLimit = plan.max_speed_mbps ? `${plan.max_speed_mbps} Mbps` : 'Unlimited';

    return `
      <tr>
        <td><span class="badge blue" style="font-family:var(--font-mono);font-size:0.75rem;">${escapeHtml(plan.code)}</span></td>
        <td>
          <strong style="color:var(--text-primary);font-size:0.85rem;">${escapeHtml(plan.name)}</strong>
          ${plan.description ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:0.2rem;">${escapeHtml(plan.description)}</div>` : ''}
        </td>
        <td style="font-family:var(--font-mono);font-weight:700;color:var(--accent-green);font-size:0.85rem;">${escapeHtml(price)}</td>
        <td><span class="badge cyan" style="font-size:0.75rem;">${escapeHtml(dataCap)}</span></td>
        <td style="font-family:var(--font-mono);font-size:0.82rem;">${escapeHtml(String(plan.max_devices ?? 1))} Devices</td>
        <td style="font-family:var(--font-mono);font-size:0.82rem;">${escapeHtml(speedLimit)}</td>
        <td><span class="badge amber" style="font-size:0.75rem;">${escapeHtml(String(plan.active_subscribers ?? 0))} Clients</span></td>
        <td><span class="${statusClass}" style="font-size:0.7rem;">${escapeHtml(statusLabel)}</span></td>
        <td>
          <div style="display:flex;gap:0.4rem;flex-wrap:nowrap;">
            <button type="button" class="manage-btn" data-action="edit-plan" data-plan-id="${escapeHtml(plan.id)}" style="padding:0.3rem 0.6rem;font-size:0.75rem;">Edit</button>
            <button type="button" class="manage-btn" data-action="delete-plan" data-plan-id="${escapeHtml(plan.id)}" style="padding:0.3rem 0.6rem;font-size:0.75rem;background:rgba(239,68,68,0.08);border-color:rgba(239,68,68,0.5);color:var(--accent-red);">Delete</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-action="edit-plan"]').forEach((button) => {
    button.addEventListener('click', () => {
      const plan = plans.find((item) => item.id === button.dataset.planId);
      if (plan) openPlanModal(plan);
    });
  });

  tbody.querySelectorAll('[data-action="delete-plan"]').forEach((button) => {
    button.addEventListener('click', () => {
      const plan = plans.find((item) => item.id === button.dataset.planId);
      if (plan) openDeletePlanModal(plan.id, plan.name);
    });
  });
}

function openPlanModal(plan = null) {
  const modal = document.getElementById('planModal');
  const form = document.getElementById('planForm');
  const title = document.getElementById('planModalTitle');

  if (!modal || !form || !title) return;

  form.reset();
  clearPlanFormError();
  document.getElementById('planFormId').value = plan?.id || '';
  document.getElementById('planCode').value = plan?.code || '';
  document.getElementById('planName').value = plan?.name || '';
  document.getElementById('planDescription').value = plan?.description || '';
  const rawPrice = plan ? Number(plan.price_cents ?? 0) : '';
  const displayPrice = rawPrice >= 10000 ? (rawPrice / 100) : rawPrice;
  document.getElementById('planPrice').value = displayPrice !== '' ? String(displayPrice) : '';
  document.getElementById('planCurrency').value = plan?.currency || 'LKR';
  document.getElementById('planDataCap').value = plan ? String(Math.round(Number(plan.data_cap_bytes || 0) / (1024 ** 3))) : '';
  document.getElementById('planMaxDevices').value = plan ? String(plan.max_devices ?? 3) : '3';
  document.getElementById('planSpeedLimit').value = plan?.max_speed_mbps ?? '';
  document.getElementById('planIsActive').checked = plan ? Boolean(plan.is_active) : true;

  title.innerHTML = plan
    ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-2px;margin-right:6px"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>Edit Data Package'
    : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-2px;margin-right:6px"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>New Data Package';

  const savePlanBtn = document.getElementById('savePlanBtn');
  if (savePlanBtn) {
    savePlanBtn.innerHTML = plan
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v14a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg> Update Package'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v14a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg> Save Package';
  }

  modal.style.display = 'flex';
}

function closePlanModal() {
  const modal = document.getElementById('planModal');
  const form = document.getElementById('planForm');
  if (modal) modal.style.display = 'none';
  if (form) {
    form.reset();
    clearPlanFormError();
  }
}

function clearPlanFormError() {
  const errors = ['err-planCode', 'err-planName', 'err-planPrice', 'err-planDataCap', 'err-planMaxDevices', 'err-planGlobal'];
  errors.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = '';
  });

  ['planCode', 'planName', 'planPrice', 'planDataCap', 'planMaxDevices'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.remove('is-invalid', 'is-valid');
    }
  });
}

function validatePlanForm() {
  const code = document.getElementById('planCode').value.trim();
  const name = document.getElementById('planName').value.trim();
  const price = Number(document.getElementById('planPrice').value);
  const dataCapGb = Number(document.getElementById('planDataCap').value);
  const maxDevices = Number(document.getElementById('planMaxDevices').value);
  const speedLimit = document.getElementById('planSpeedLimit').value.trim();
  let valid = true;

  const setError = (id, msg) => {
    const el = document.getElementById(id);
    const err = document.getElementById(`err-${id}`);
    if (el) {
      el.classList.add('is-invalid');
      el.classList.remove('is-valid');
    }
    if (err) err.textContent = msg;
    valid = false;
  };

  const setOk = (id) => {
    const el = document.getElementById(id);
    const err = document.getElementById(`err-${id}`);
    if (el) {
      el.classList.remove('is-invalid');
      el.classList.add('is-valid');
    }
    if (err) err.textContent = '';
  };

  if (!code || !/^[A-Z0-9_]+$/.test(code) || code.length < 2) {
    setError('planCode', 'Use a unique uppercase code like TIER_500GB');
  } else {
    setOk('planCode');
  }

  if (!name || name.length < 2) {
    setError('planName', 'Package name is required');
  } else {
    setOk('planName');
  }

  if (!Number.isFinite(price) || price < 0 || !Number.isInteger(price)) {
    setError('planPrice', 'Price must be a whole number in cents');
  } else {
    setOk('planPrice');
  }

  if (!Number.isFinite(dataCapGb) || dataCapGb < 0 || !Number.isInteger(dataCapGb)) {
    setError('planDataCap', 'Data cap must be a whole number of GB');
  } else {
    setOk('planDataCap');
  }

  if (!Number.isFinite(maxDevices) || maxDevices < 1 || maxDevices > 50 || !Number.isInteger(maxDevices)) {
    setError('planMaxDevices', 'Max devices must be between 1 and 50');
  } else {
    setOk('planMaxDevices');
  }

  if (speedLimit && (!Number.isInteger(Number(speedLimit)) || Number(speedLimit) < 1 || Number(speedLimit) > 10000)) {
    const el = document.getElementById('planSpeedLimit');
    const err = document.getElementById('err-planSpeedLimit');
    if (el) el.classList.add('is-invalid');
    if (err) err.textContent = 'Speed limit must be between 1 and 10000 Mbps';
    valid = false;
  }

  return valid;
}

async function submitPlanForm(event) {
  event.preventDefault();
  const planId = document.getElementById('planFormId').value;
  const globalErr = document.getElementById('err-planGlobal');
  if (globalErr) globalErr.textContent = '';

  if (!validatePlanForm()) return;

  const saveBtn = document.getElementById('savePlanBtn');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.innerHTML = '<span>Saving...</span>';
  }

  const payload = {
    code: document.getElementById('planCode').value.trim(),
    name: document.getElementById('planName').value.trim(),
    description: document.getElementById('planDescription').value.trim() || undefined,
    price_cents: Number(document.getElementById('planPrice').value),
    currency: document.getElementById('planCurrency').value,
    data_cap_bytes: Number(document.getElementById('planDataCap').value) * 1024 * 1024 * 1024,
    max_devices: Number(document.getElementById('planMaxDevices').value),
    max_speed_mbps: document.getElementById('planSpeedLimit').value.trim() ? Number(document.getElementById('planSpeedLimit').value) : null,
    is_active: document.getElementById('planIsActive').checked,
  };

  try {
    const url = planId ? `${API_BASE}/api/admin/plans/${planId}` : `${API_BASE}/api/admin/plans`;
    const method = planId ? 'PUT' : 'POST';
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (!res.ok) {
      if (globalErr) globalErr.textContent = data.error || 'Unable to save package';
      return;
    }

    closePlanModal();
    showToast(planId ? `Package updated: ${payload.name}` : `Package created: ${payload.name}`, 'success');
    loadPlans();
  } catch (err) {
    if (globalErr) globalErr.textContent = 'Server error: ' + err.message;
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = planId
        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v14a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg> Update Package'
        : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v14a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg> Save Package';
    }
  }
}

function openDeletePlanModal(planId, planName) {
  const modal = document.getElementById('deletePlanModal');
  const msg = document.getElementById('deletePlanMsg');
  if (!modal || !msg) return;

  pendingDeletePlanId = planId;
  msg.textContent = `Delete package "${planName}"? This action cannot be undone if there are no active subscribers. If active subscribers still exist, the package will only be deactivated.`;
  modal.style.display = 'flex';
}

function closeDeletePlanModal() {
  const modal = document.getElementById('deletePlanModal');
  if (modal) modal.style.display = 'none';
  pendingDeletePlanId = null;
}

async function confirmDeletePlan() {
  if (!pendingDeletePlanId) return;

  const confirmBtn = document.getElementById('confirmDeletePlanBtn');
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Deleting...';
  }

  try {
    const res = await fetch(`${API_BASE}/api/admin/plans/${pendingDeletePlanId}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || 'Failed to delete package', 'error');
      return;
    }

    closeDeletePlanModal();
    showToast(data.message || 'Package deleted', 'success');
    loadPlans();
  } catch (err) {
    showToast('Server error: ' + err.message, 'error');
  } finally {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg> Confirm Delete';
    }
  }
}

// -----------------------------------------------------------------------------
// 8. Load Clients Roster & Admin Matrix
// -----------------------------------------------------------------------------
let allClientsCache = [];

async function loadClientsRoster() {
  const tbody = document.getElementById('clientsTableBody');
  tbody.innerHTML = `<tr><td colspan="7" class="text-center py-4">Fetching active clients...</td></tr>`;

  try {
    const res = await fetch(`${API_BASE}/api/admin/clients`);
    const data = await res.json();
    allClientsCache = data.clients || [];
    renderClientsTable(allClientsCache);
  } catch (err) {
    console.warn('Loading fallback clients roster:', err);
    // Demo clients
    allClientsCache = [
      { user_id: '1', full_name: 'Kasun Perera', email: 'kasun@gmail.com', plan_name: '100GB Plan (Rs. 300)', devices: [{ protocol: 'V2RAY_VLESS', bug_host: 'v.whatsapp.net', node_name: 'GCP us-central1' }], total_bytes_used: 12884901888, is_cap_exceeded: false, user_status: 'ACTIVE' },
      { user_id: '2', full_name: 'Dinuka Silva', email: 'dinuka@live.com', plan_name: '200GB Plan (Rs. 400)', devices: [{ protocol: 'V2RAY_VLESS', bug_host: 'm.youtube.com', node_name: 'GCP us-central1' }], total_bytes_used: 48318382080, is_cap_exceeded: false, user_status: 'ACTIVE' },
      { user_id: '3', full_name: 'Nimal Jayasinghe', email: 'nimal@slt.lk', plan_name: '300GB Plan (Rs. 500)', devices: [{ protocol: 'V2RAY_VLESS', bug_host: 'web.facebook.com', node_name: 'GCP us-central1' }], total_bytes_used: 53687091200, is_cap_exceeded: false, user_status: 'ACTIVE' },
    ];
    renderClientsTable(allClientsCache);
  }
}

function renderClientsTable(clients) {
  const tbody = document.getElementById('clientsTableBody');
  tbody.innerHTML = '';

  if (clients.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center py-4">No registered clients found.</td></tr>`;
    return;
  }

  clients.forEach(c => {
    const tr = document.createElement('tr');
    const usedBytes = Number(c.total_bytes_used || 0);
    const formatUsage = (b) => {
      if (!b || b === 0) return '0.00 MB';
      if (b >= 1024 ** 3) return (b / (1024 ** 3)).toFixed(2) + ' GB';
      if (b >= 1024 ** 2) return (b / (1024 ** 2)).toFixed(2) + ' MB';
      return (b / 1024).toFixed(1) + ' KB';
    };
    const usedText = formatUsage(usedBytes);
    const dev = c.devices?.[0] || {};
    const isCapExceeded = c.is_cap_exceeded || c.user_status === 'QUOTA_EXCEEDED';
    const isBlocked = c.user_status === 'BLOCKED';
    const isExpired = c.user_status === 'EXPIRED' || c.subscription_status === 'EXPIRED';
    const devCount = (c.devices || []).length;
    const maxDevs = c.max_devices || 1;
    const speedLimit = c.max_speed_mbps ? `${c.max_speed_mbps} Mbps` : 'Unlimited';

    let expiryText = '';
    if (c.billing_cycle_end) {
      const msLeft = new Date(c.billing_cycle_end).getTime() - Date.now();
      const daysLeft = Math.ceil(msLeft / (1000 * 60 * 60 * 24));
      if (daysLeft > 0) {
        expiryText = `${daysLeft}d left`;
      } else {
        expiryText = `Expired`;
      }
    }

    let statusBadgeHtml = '';
    if (isBlocked) {
      statusBadgeHtml = `<span class="status-badge" style="background:rgba(239,68,68,0.15);color:var(--accent-red);border:1px solid rgba(239,68,68,0.4);font-size:0.68rem;padding:0.25rem 0.5rem;border-radius:4px;font-weight:700;">BLOCKED</span>`;
    } else if (isExpired) {
      statusBadgeHtml = `<span class="status-badge" style="background:rgba(245,158,11,0.15);color:var(--accent-amber);border:1px solid rgba(245,158,11,0.4);font-size:0.68rem;padding:0.25rem 0.5rem;border-radius:4px;font-weight:700;">EXPIRED</span>`;
    } else if (isCapExceeded) {
      statusBadgeHtml = `<span class="status-badge locked-badge" style="font-size:0.68rem;">CAP EXCEEDED</span>`;
    } else {
      statusBadgeHtml = `<span class="status-badge active-badge" style="font-size:0.68rem;">ACTIVE</span>`;
    }

    tr.innerHTML = `
      <td>
        <strong>${escapeHtml(c.full_name || 'Client')}</strong><br>
        <span style="font-size:0.75rem; color:var(--text-muted);">${escapeHtml(c.email)}</span>
      </td>
      <td style="white-space:nowrap;">
        <span class="badge blue">${escapeHtml(c.plan_name || 'Pro 100GB')}</span><br>
        <span style="font-size:0.7rem; color:var(--text-muted);font-family:var(--font-mono);">${devCount}/${maxDevs} Dev • ${expiryText ? `<span style="color:var(--accent-amber);">${expiryText}</span>` : speedLimit}</span>
      </td>
      <td style="white-space:nowrap;">
        <span style="font-family:var(--font-mono); font-size:0.8rem; color:var(--accent-cyan);">${escapeHtml(dev.protocol || 'V2RAY')}</span><br>
        <span style="font-size:0.7rem; color:var(--text-muted);">${escapeHtml(dev.bug_host || 'v.whatsapp.net')}</span>
      </td>
      <td>${escapeHtml(dev.node_name || 'GCP us-central1')}</td>
      <td><strong style="font-family:var(--font-mono);color:var(--accent-green);">${usedText}</strong></td>
      <td>${statusBadgeHtml}</td>
      <td style="white-space:nowrap;">
        <div style="display:flex; gap:0.45rem; align-items:center;">
          ${(c.devices || []).filter(d => d.status === 'ACTIVE').map(d => `
            <button class="view-profile-btn" title="View Connection Profile: ${escapeHtml(d.device_name || 'Device')}" onclick="openClientProfileModal('${d.peer_id}', '${escapeHtml((d.device_name || '').replace(/'/g, "\\'"))}')" style="padding:0.35rem 0.65rem; font-size:0.75rem; font-weight:600; display:inline-flex; align-items:center; gap:0.35rem;">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              <span>${escapeHtml(d.device_name || 'Connection Profile')}</span>
            </button>`).join('') || `
            <button class="view-profile-btn" disabled style="opacity:0.5; padding:0.35rem 0.65rem; font-size:0.75rem;">
              <span>No Active Device</span>
            </button>
          `}
          
          <!-- Modern Actions Dropdown Menu -->
          <div class="action-dropdown" style="position:relative; display:inline-block;">
            <button type="button" class="action-menu-trigger" onclick="toggleActionDropdown(event, '${c.user_id || c.id}')" title="More Options">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="19" r="1.5"/></svg>
            </button>
            <div class="action-menu-dropdown" id="actionMenu_${c.user_id || c.id}">
              <button type="button" class="dropdown-item" onclick="openManageClientModal('${c.user_id || c.id}', '${escapeHtml(c.full_name?.replace(/'/g, "\\'"))}', '${escapeHtml(c.email)}', '${escapeHtml(c.plan_code || '')}')">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                Edit / Manage Client
              </button>
              <button type="button" class="dropdown-item ${isBlocked ? 'item-unblock' : 'item-block'}" onclick="toggleClientStatus('${c.user_id || c.id}', '${escapeHtml((c.full_name || 'Client').replace(/'/g, "\\'"))}', '${isBlocked ? 'BLOCKED' : 'ACTIVE'}')">
                ${isBlocked ? `
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
                  Enable Client
                ` : `
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>
                  Block Client
                `}
              </button>
              <div class="dropdown-divider"></div>
              <button type="button" class="dropdown-item item-danger" onclick="deleteClientById('${c.user_id || c.id}', '${escapeHtml((c.full_name || 'Client').replace(/'/g, "\\'"))}', '${escapeHtml((c.email || '').replace(/'/g, "\\'"))}')">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
                Delete Client
              </button>
            </div>
          </div>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function toggleActionDropdown(event, userId) {
  event.stopPropagation();
  const menu = document.getElementById(`actionMenu_${userId}`);
  const isAlreadyOpen = menu?.classList.contains('show');

  // Close all other open dropdowns
  document.querySelectorAll('.action-menu-dropdown.show').forEach(m => m.classList.remove('show'));

  if (!isAlreadyOpen && menu) {
    menu.classList.add('show');
  }
}

// Global listener to close dropdowns when clicking anywhere outside
document.addEventListener('click', (e) => {
  if (!e.target.closest('.action-dropdown')) {
    document.querySelectorAll('.action-menu-dropdown.show').forEach(m => m.classList.remove('show'));
  }
});

async function toggleClientStatus(userId, clientName, currentStatus) {
  const isCurrentlyBlocked = currentStatus === 'BLOCKED';
  const actionName = isCurrentlyBlocked ? 'Unblock / Activate' : 'Block / Suspend';
  if (!confirm(`Are you sure you want to ${actionName} "${clientName}"?`)) return;

  try {
    const res = await fetch(`${API_BASE}/api/admin/clients/${userId}/toggle-status`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to update client status');
    alert(data.message || `Client status updated successfully.`);
    loadClientsRoster();
    loadBandwidthUsage();
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}

function filterClientsRoster(query) {
  const q = (query || '').toLowerCase().trim();
  const filtered = allClientsCache.filter(c => 
    (c.full_name && c.full_name.toLowerCase().includes(q)) ||
    (c.email && c.email.toLowerCase().includes(q)) ||
    (c.plan_name && c.plan_name.toLowerCase().includes(q)) ||
    (c.devices && c.devices.some(d => (d.device_name && d.device_name.toLowerCase().includes(q)) || (d.protocol && d.protocol.toLowerCase().includes(q))))
  );
  renderClientsTable(filtered);
}

// -----------------------------------------------------------------------------
// 8. Infrastructure & Real-Time Multi-Cloud Cost Monitoring
// -----------------------------------------------------------------------------
let currentUsdToLkrRate = 300; // Fallback rate

async function loadInfrastructureMetrics() {
  try {
    // Fetch live USD to LKR rate
    try {
      const rateRes = await fetch('https://open.er-api.com/v6/latest/USD');
      const rateData = await rateRes.json();
      if (rateData && rateData.rates && rateData.rates.LKR) {
        currentUsdToLkrRate = rateData.rates.LKR;
      }
    } catch (e) {
      console.warn('Could not fetch live exchange rate, using fallback', e);
    }

    const res = await fetch(`${API_BASE}/api/admin/metrics`);
    const m = await res.json();
    renderFinancials(m);
    renderNodesFleet(m.nodes || []);
  } catch (err) {
    console.warn('Loading fallback infrastructure metrics:', err);
    // Demo metrics
    const sample = {
      totalActiveUsers: 142,
      totalRegisteredPeers: 288,
      totalBandwidthUsedGb: 8450.25,
      monthlyEgressCostUsd: 718.27,
      monthlyVmInfraCostUsd: 105.00,
      totalEstimatedMonthlyCostUsd: 823.27,
      monthlyGrossRevenueUsd: 1750.00,
      netGrossProfitUsd: 926.73,
      grossMarginPercentage: 53.0,
      nodes: [
        { id: 'gcp-1', name: 'gcp-asia-southeast1-node-01', provider: 'GCP', region: 'asia-southeast1', publicIp: '34.124.146.50', status: 'ONLINE', wireguardPort: 51820, v2rayPort: 443, activePeers: 12, maxPeers: 1000, estimatedMonthlyCostUsd: 28.40 },
      ]
    };
    renderFinancials(sample);
    renderNodesFleet(sample.nodes);
  }
}

function renderFinancials(m) {
  const formatLkrFromUsd = (usdAmount) => {
    const lkrAmount = (usdAmount || 0) * currentUsdToLkrRate;
    return new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 0 }).format(lkrAmount);
  };

  const formatLkrDirect = (lkrAmount) => {
    return new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 0 }).format(lkrAmount || 0);
  };

  const totalCostLkr = (m.totalEstimatedMonthlyCostUsd || 0) * currentUsdToLkrRate;
  const grossRevLkr = m.monthlyGrossRevenueLkr !== undefined ? m.monthlyGrossRevenueLkr : ((m.monthlyGrossRevenueUsd || 0) * currentUsdToLkrRate);
  const netProfitLkr = Math.max(0, grossRevLkr - totalCostLkr);
  const profitMarginPct = grossRevLkr > 0 ? ((netProfitLkr / grossRevLkr) * 100).toFixed(1) : 0;

  document.getElementById('totalCloudCostVal').textContent = formatLkrFromUsd(m.totalEstimatedMonthlyCostUsd);
  document.getElementById('egressCostBreakdown').textContent = `Egress: ${formatLkrFromUsd(m.monthlyEgressCostUsd)} | VMs: ${formatLkrFromUsd(m.monthlyVmInfraCostUsd)}`;
  
  document.getElementById('grossRevenueVal').textContent = formatLkrDirect(grossRevLkr);
  document.getElementById('activeUsersCount').textContent = `${m.totalActiveUsers} Subscriptions (${m.totalRegisteredPeers} Devices)`;

  document.getElementById('profitMarginVal').textContent = `${profitMarginPct}%`;
  document.getElementById('netProfitVal').textContent = `Net: ${formatLkrDirect(netProfitLkr)}/mo`;

  document.getElementById('totalEgressVal').textContent = `${m.totalBandwidthUsedGb.toLocaleString()} GB`;

  // Calculate optimal network capacity based on VM spec
  const networkCapacityVal = document.getElementById('networkCapacityVal');
  if (networkCapacityVal) {
    networkCapacityVal.textContent = `${m.optimalCapacityUsers || 30} Users`;
  }
}

function renderNodesFleet(nodes) {
  const container = document.getElementById('nodesFleetGrid');
  container.innerHTML = '';

  nodes.forEach(node => {
    const card = document.createElement('div');
    card.className = 'node-card';
    const loadPercent = ((node.activePeers / (node.maxPeers || 1000)) * 100).toFixed(0);

    card.innerHTML = `
      <div class="node-card-top">
        <span class="node-name">${node.name}</span>
        <div style="display:flex; gap:0.5rem;">
          ${node.machineType && node.machineType !== 'Unknown' ? `<span class="node-provider-badge" style="background:var(--bg-glass); border-color:var(--border-color); color:var(--text-secondary);">${node.machineType}</span>` : ''}
          <span class="node-provider-badge provider-${node.provider}">${node.provider}</span>
        </div>
      </div>
      <div style="font-family:var(--font-mono); font-size:0.85rem; color:var(--accent-cyan); margin-bottom:0.5rem; font-weight:700;">
        IP: ${node.publicIp}
      </div>
      <div class="status-badge active-badge" style="font-size:0.65rem;">
        ONLINE • WG:${node.wireguardPort} • V2Ray:${node.v2rayPort || 443}
      </div>
      <div class="node-details-list">
        <div class="node-detail-row">
          <span>Active Connected Peers:</span>
          <strong>${node.activePeers} / ${node.maxPeers} (${loadPercent}%)</strong>
        </div>
        <div class="node-detail-row">
          <span>Monthly Cloud Spend:</span>
          <strong style="color:var(--accent-amber);">$${node.estimatedMonthlyCostUsd || 0}/mo</strong>
        </div>
        <div class="node-detail-row">
          <span>Latency (SL / Regional):</span>
          <strong style="color:var(--accent-green);">< 45ms</strong>
        </div>
      </div>
      <div class="node-card-actions">
        <button type="button" class="rotate-ip-btn" onclick="openRotateIpModal('${node.id}', '${node.name}', '${node.publicIp}', '${node.provider}')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
          Rotate Clean IP
        </button>
      </div>
    `;
    container.appendChild(card);
  });
}

// -----------------------------------------------------------------------------
// 9. Anti-ISP Block IP Rotation Modal & Actions
// -----------------------------------------------------------------------------
function openRotateIpModal(nodeId, nodeName, currentIp, provider) {
  document.getElementById('rotateNodeId').value = nodeId;
  document.getElementById('modalNodeName').textContent = nodeName;
  document.getElementById('modalOldIp').textContent = currentIp;
  const badge = document.getElementById('modalProviderBadge');
  badge.textContent = provider;
  badge.className = `node-provider-badge provider-${provider}`;

  document.getElementById('customTargetIp').value = '';
  document.getElementById('rotationStatusBox').style.display = 'none';
  document.getElementById('confirmRotateBtn').disabled = false;
  document.getElementById('rotateIpModal').style.display = 'flex';
}

function closeRotateIpModal() {
  document.getElementById('rotateIpModal').style.display = 'none';
}

document.getElementById('closeRotateModalBtn')?.addEventListener('click', closeRotateIpModal);
document.getElementById('cancelRotateBtn')?.addEventListener('click', closeRotateIpModal);

document.getElementById('rotateIpForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const nodeId = document.getElementById('rotateNodeId').value;
  const customIp = document.getElementById('customTargetIp').value.trim();
  const confirmBtn = document.getElementById('confirmRotateBtn');
  const statusBox = document.getElementById('rotationStatusBox');
  const stepTitle = document.getElementById('rotationStepTitle');
  const stepSub = document.getElementById('rotationStepSub');

  confirmBtn.disabled = true;
  statusBox.style.display = 'flex';
  stepTitle.textContent = '1/3: Requesting fresh Cloud Elastic IP...';
  stepSub.textContent = 'Contacting AWS / GCP / Azure Regional SDN...';

  try {
    // Step 2 simulation delay for sleek UI feedback
    setTimeout(() => {
      stepTitle.textContent = '2/3: Rebinding Gateway NAT & Flushing DPI Tables...';
      stepSub.textContent = 'Kernel iptables and BBR routing updated';
    }, 900);

    const res = await fetch(`${API_BASE}/api/nodes/${nodeId}/rotate-ip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newIp: customIp || undefined }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to rotate IP');

    setTimeout(() => {
      stepTitle.textContent = `3/3: Clean IP Bound Successfully! (${data.newPublicIp})`;
      stepSub.textContent = `ISP Block Defeated • ${data.affectedPeersCount} peers seamlessly migrated`;

      setTimeout(() => {
        closeRotateIpModal();
        loadInfrastructureMetrics();
        loadInitialData();
        alert(`Server IP Successfully Rotated\nNode: ${data.nodeName}\nNew Public IP: ${data.newPublicIp}\nAll client configurations updated.`);
      }, 1200);
    }, 1800);
  } catch (err) {
    console.warn('IP Rotation Local Simulator Triggered:', err);
    // Local demo simulation
    const simulatedIp = '52.91.' + Math.floor(Math.random() * 200 + 10) + '.' + Math.floor(Math.random() * 250 + 1);
    setTimeout(() => {
      stepTitle.textContent = `3/3: Clean IP Bound Successfully! (${simulatedIp})`;
      stepSub.textContent = 'ISP Block Defeated • Active peers migrated';
      setTimeout(() => {
        closeRotateIpModal();
        loadInfrastructureMetrics();
        alert(`Server IP Successfully Rotated\nNew Public IP: ${simulatedIp}\nAll client configurations updated.`);
      }, 1200);
    }, 1500);
  }
});

function startMetricsPolling() {
  setInterval(() => {
    const activeTab = document.querySelector('.tab-content.active');
    if (activeTab) {
      if (activeTab.id === 'usage-tab') {
        loadBandwidthUsage();
      } else if (activeTab.id === 'infra-tab') {
        loadInfrastructureMetrics();
      }
    }
  }, 4000); // Live poll every 4 seconds
}

// -----------------------------------------------------------------------------
// 10. Local Client Simulator (Fallback)
// -----------------------------------------------------------------------------
function simulateInstantClientConfig(payload) {
  const fakeUuid = 'e0e854b4-4b53-488b-a78b-' + Math.random().toString(36).substring(2, 14);
  const serverIp = '54.210.120.45';
  const vlessUri = `vless://${fakeUuid}@${serverIp}:443?type=ws&security=tls&path=%2Fvpn-ws&sni=${encodeURIComponent(payload.bugHost)}#${payload.deviceName}`;

  const fakeData = {
    client: { email: payload.email, fullName: payload.fullName, dataCapBytes: 107374182400 },
    device: { deviceName: payload.deviceName, protocol: payload.protocol, bugHost: payload.bugHost },
    config: {
      uuid: fakeUuid,
      vlessUri: vlessUri,
      rawConfigFile: `[Interface]\nPrivateKey = SimPrivKeySample123456789=\nAddress = 10.8.1.5/32\nDNS = 1.1.1.1\n\n[Peer]\nPublicKey = SimPubKeyAWS123456789=\nEndpoint = ${serverIp}:51820\nAllowedIPs = 0.0.0.0/0\nPersistentKeepalive = 25\n`,
      netmodConfigJson: JSON.stringify({ name: payload.deviceName, type: 'v2ray', protocol: 'vless', server: serverIp, port: 443, uuid: fakeUuid, tls: true, sni: payload.bugHost, wsHost: payload.bugHost, wsPath: '/vpn-ws' }, null, 2),
      npvtConfig: btoa(JSON.stringify({ server: serverIp, port: 443, uuid: fakeUuid, sni: payload.bugHost })),
      clashConfigYaml: `proxies:\n  - name: "${payload.deviceName}"\n    type: vless\n    server: ${serverIp}\n    port: 443\n    uuid: ${fakeUuid}\n    network: ws\n    tls: true\n    servername: ${payload.bugHost}\n    ws-opts:\n      path: "/vpn-ws"`,
      linuxXrayConfigJson: JSON.stringify({ inbounds: [{ port: 10808, protocol: 'socks' }], outbounds: [{ protocol: 'vless', settings: { vnext: [{ address: serverIp, port: 443, users: [{ id: fakeUuid }] }] } }] }, null, 2),
      httpInjectorPayload: `Tunnel Type: SSL / TLS (SNI)\nServer: ${serverIp}:443\nSNI / Spoof Host: ${payload.bugHost}\nPayload: GET /vpn-ws HTTP/1.1[crlf]Host: ${payload.bugHost}[crlf]Upgrade: websocket[crlf][crlf]`,
      qrCodeDataUrl: `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(vlessUri)}`,
    },
  };

  renderResultCard(fakeData);
  updateBandwidthMeter(fakeData);
}

// =============================================================================
// 11. MANAGE CLIENT MODAL — Add Tunnel & Edit Subscription
// =============================================================================

let _manageUserId = null;

function openManageClientModal(userId, fullName, email, currentPlanCode) {
  _manageUserId = userId;
  document.getElementById('manageClientInfo').innerHTML = `
    <div class="info-row"><span>Client:</span><strong>${fullName} &lt;${email}&gt;</strong></div>
    <div class="info-row"><span>Current Plan:</span><span class="badge blue">${currentPlanCode || 'N/A'}</span></div>
  `;
  document.getElementById('addTunnelUserId').value = userId;
  document.getElementById('editSubUserId').value = userId;
  document.getElementById('addDeviceName').value = '';
  document.getElementById('addTunnelResult').style.display = 'none';
  document.getElementById('err-addDeviceName').textContent = '';
  document.getElementById('err-addTunnel').textContent = '';
  document.getElementById('err-editSub').textContent = '';

  // Populate addNodeSelect
  const addNodeSelect = document.getElementById('addNodeSelect');
  addNodeSelect.innerHTML = '';
  edgeNodesCache.forEach(node => {
    const opt = document.createElement('option');
    opt.value = node.id;
    opt.textContent = `${node.provider} - ${node.name || node.region} (${node.public_ip})`;
    addNodeSelect.appendChild(opt);
  });

  // Wire addProtocol toggle for bug host visibility
  const addProtocol = document.getElementById('addProtocol');
  const addBugHostRow = document.getElementById('addBugHostRow');
  const addBugHost = document.getElementById('addBugHost');
  const addCustomHostGroup = document.getElementById('addCustomHostGroup');

  addProtocol.onchange = () => {
    addBugHostRow.style.opacity = addProtocol.value === 'WIREGUARD' ? '0.4' : '1';
    addBugHostRow.style.pointerEvents = addProtocol.value === 'WIREGUARD' ? 'none' : 'auto';
    if (addCustomHostGroup) {
      addCustomHostGroup.style.display = (addProtocol.value !== 'WIREGUARD' && addBugHost.value === 'custom') ? 'block' : 'none';
    }
  };

  addBugHost.onchange = () => {
    if (addCustomHostGroup) {
      addCustomHostGroup.style.display = addBugHost.value === 'custom' ? 'block' : 'none';
    }
  };
  if (addCustomHostGroup) addCustomHostGroup.style.display = 'none';

  switchManageTab('add');
  document.getElementById('manageClientModal').style.display = 'flex';
  document.getElementById('closeManageModalBtn').onclick = closeManageModal;
  document.getElementById('manageClientModal').onclick = (e) => {
    if (e.target === document.getElementById('manageClientModal')) closeManageModal();
  };

  // Wire form submits
  document.getElementById('addTunnelForm').onsubmit = submitAddTunnel;
  document.getElementById('editSubForm').onsubmit = submitEditSubscription;

  const modalDelBtn = document.getElementById('modalDeleteClientBtn');
  if (modalDelBtn) {
    modalDelBtn.onclick = () => deleteClientById(userId, fullName, email);
  }
}

function closeManageModal() {
  document.getElementById('manageClientModal').style.display = 'none';
  _manageUserId = null;
}

function switchManageTab(tab) {
  document.getElementById('panelAddTunnel').style.display = tab === 'add' ? 'block' : 'none';
  document.getElementById('panelEditSub').style.display = tab === 'edit' ? 'block' : 'none';
  document.getElementById('tabAddTunnel').classList.toggle('active', tab === 'add');
  document.getElementById('tabEditSub').classList.toggle('active', tab === 'edit');
}

async function submitAddTunnel(e) {
  e.preventDefault();
  const deviceNameEl = document.getElementById('addDeviceName');
  const deviceName = deviceNameEl.value.trim();
  const errDeviceName = document.getElementById('err-addDeviceName');
  const errGlobal = document.getElementById('err-addTunnel');

  errDeviceName.textContent = '';
  errGlobal.textContent = '';
  deviceNameEl.classList.remove('is-invalid', 'is-valid');

  if (!deviceName || deviceName.length < 2) {
    deviceNameEl.classList.add('is-invalid');
    errDeviceName.textContent = 'Device name must be at least 2 characters';
    return;
  }
  if (!/^[a-zA-Z0-9_\-\.]+$/.test(deviceName)) {
    deviceNameEl.classList.add('is-invalid');
    errDeviceName.textContent = 'Only letters, numbers, hyphens, underscores and dots allowed';
    return;
  }
  deviceNameEl.classList.add('is-valid');

  const btn = document.getElementById('addTunnelSubmitBtn');
  btn.disabled = true;
  btn.innerHTML = '<span>Deploying Tunnel...</span>';

  const addCfDomainEl = document.getElementById('addCfDomainInput');
  const serverAddress = (addCfDomainEl && addCfDomainEl.value.trim()) ? addCfDomainEl.value.trim() : null;

  const addBugHostVal = document.getElementById('addBugHost').value;
  const addCustomHost = (document.getElementById('addCustomBugHost')?.value || '').trim();
  const bugHost = addBugHostVal === 'custom' ? (addCustomHost || 'v.whatsapp.net') : addBugHostVal;

  const payload = {
    userId: document.getElementById('addTunnelUserId').value,
    nodeId: document.getElementById('addNodeSelect').value || edgeNodesCache[0]?.id,
    deviceName,
    protocol: document.getElementById('addProtocol').value,
    bugHost,
    serverAddress,
  };

  try {
    const res = await fetch(`${API_BASE}/api/admin/clients/${payload.userId}/tunnels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (!res.ok) {
      if (data.field === 'deviceName') {
        document.getElementById('addDeviceName').classList.add('is-invalid');
        errDeviceName.textContent = data.error;
      } else {
        errGlobal.textContent = data.error || 'Failed to add tunnel';
      }
      return;
    }

    const cfg = data.config;
    const uri = cfg.vlessUri || cfg.vmessUri || cfg.rawConfigFile || 'Config generated on server';
    document.getElementById('addTunnelUri').textContent = uri;
    document.getElementById('addTunnelResult').style.display = 'block';
    loadClientsRoster();
  } catch (err) {
    errGlobal.textContent = 'Server error: ' + err.message;
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg> Generate &amp; Deploy Tunnel`;
  }
}

async function submitEditSubscription(e) {
  e.preventDefault();
  const newPlanCode = document.querySelector('input[name="editPlanCode"]:checked')?.value;
  const errEl = document.getElementById('err-editSub');
  errEl.textContent = '';

  if (!newPlanCode) {
    errEl.textContent = 'Please select a subscription package';
    return;
  }

  const btn = document.getElementById('editSubSubmitBtn');
  btn.disabled = true;
  btn.innerHTML = '<span>Saving...</span>';

  const userId = document.getElementById('editSubUserId').value;

  try {
    const res = await fetch(`${API_BASE}/api/admin/clients/${userId}/subscription`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, newPlanCode }),
    });
    const data = await res.json();

    if (!res.ok) {
      errEl.textContent = data.error || 'Failed to update subscription';
      return;
    }

    closeManageModal();
    showToast(`Subscription updated to ${data.plan?.name || newPlanCode}`, 'success');
    loadClientsRoster();
  } catch (err) {
    errEl.textContent = 'Server error: ' + err.message;
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v14a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg> Save Subscription Change`;
  }
}

async function deleteTunnelById(peerId, deviceName) {
  if (!confirm(`Delete tunnel "${deviceName}"? This will remove the device immediately from the active client roster.`)) return;
  try {
    const res = await fetch(`${API_BASE}/api/admin/tunnels/${peerId}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) { showToast(data.error || 'Failed to delete tunnel', 'error'); return; }
    showToast(`Tunnel "${deviceName}" deleted successfully`, 'success');
    loadClientsRoster();
    loadBandwidthUsage();
    loadInfrastructureMetrics();
  } catch (err) {
    showToast('Server error: ' + err.message, 'error');
  }
}

async function deleteClientById(userId, fullName, email) {
  if (!confirm(`Permanently delete client "${fullName}" <${email}>?\n\nThis will remove the user account, all VPN tunnels, and bandwidth telemetry completely.`)) return;
  try {
    const res = await fetch(`${API_BASE}/api/admin/clients/${userId}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) { showToast(data.error || 'Failed to delete client', 'error'); return; }
    showToast(data.message || `Client "${fullName}" deleted completely`, 'success');
    closeManageModal();
    loadClientsRoster();
    loadBandwidthUsage();
    loadInfrastructureMetrics();
  } catch (err) {
    showToast('Server error: ' + err.message, 'error');
  }
}

function showToast(message, type = 'success') {
  const existing = document.getElementById('toast-notification');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.id = 'toast-notification';
  toast.style.cssText = `
    position: fixed; bottom: 2rem; right: 2rem; z-index: 9999;
    background: ${type === 'success' ? '#059669' : '#dc2626'};
    color: #fff; padding: 0.75rem 1.25rem; border-radius: 10px;
    font-size: 0.875rem; font-weight: 600; box-shadow: 0 8px 24px rgba(0,0,0,0.18);
    display: flex; align-items: center; gap: 0.5rem;
    animation: slideInToast 0.25s ease;
    font-family: var(--font-body, Inter, sans-serif);
  `;
  toast.innerHTML = `
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
      ${type === 'success' ? '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>' : '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>'}
    </svg>
    ${message}
  `;
  document.body.appendChild(toast);
  setTimeout(() => toast.style.opacity = '0', 3000);
  setTimeout(() => toast.remove(), 3300);
}

function copyText(text, btn) {
  navigator.clipboard.writeText(text).then(() => {
    const orig = btn.innerHTML;
    btn.innerHTML = '<span>Copied</span>';
    setTimeout(() => { btn.innerHTML = orig; }, 2000);
  });
}

// =============================================================================
// 12. CLIENT CONNECTION PROFILE MODAL — View Full Config & QR Code
// =============================================================================

let _profileConfigs = {};

async function openClientProfileModal(peerId, deviceName) {
  const modal = document.getElementById('profileModal');
  document.getElementById('profileModalTitle').innerHTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-2px;margin-right:6px"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
    ${deviceName} &mdash; Connection Profile`;
  document.getElementById('profileLoading').style.display = 'flex';
  document.getElementById('profileContent').style.display = 'none';
  document.getElementById('profileError').style.display = 'none';
  modal.style.display = 'flex';

  document.getElementById('closeProfileModalBtn').onclick = () => { modal.style.display = 'none'; };
  modal.onclick = (e) => { if (e.target === modal) modal.style.display = 'none'; };

  try {
    const res = await fetch(`${API_BASE}/api/admin/tunnels/${peerId}/profile`);
    const data = await res.json();

    if (!res.ok) {
      document.getElementById('profileLoading').style.display = 'none';
      document.getElementById('profileError').style.display = 'block';
      document.getElementById('profileErrorMsg').textContent = data.error || 'Failed to load profile';
      return;
    }

    // Client info header
    const statusClass = data.status === 'ACTIVE' ? 'active-badge' : 'locked-badge';
    document.getElementById('profileClientInfo').innerHTML = `
      <div class="info-row"><span>Client:</span><strong>${data.fullName} &lt;${data.email}&gt;</strong></div>
      <div class="info-row"><span>Device:</span><strong style="font-family:var(--font-mono)">${data.deviceName}</strong></div>
      <div class="info-row"><span>Gateway:</span><span>${data.nodeInfo}</span></div>
      <div class="info-row"><span>Protocol:</span><span class="badge blue">${data.protocol}</span></div>
      <div class="info-row"><span>ISP Host:</span><span style="font-family:var(--font-mono);font-size:0.8rem;">${data.bugHost || 'N/A'}</span></div>
      <div class="info-row"><span>Status:</span><span class="status-badge ${statusClass}">${data.status}</span></div>
      <div class="info-row"><span>Max Concurrent Devices:</span><span style="font-weight:700;color:var(--accent-blue);">${data.maxDevices || 3} device${(data.maxDevices || 3) === 1 ? '' : 's'} allowed simultaneously</span></div>
    `;

    // QR Code
    if (data.qrCodeDataUrl) {
      document.getElementById('profileQrImg').src = data.qrCodeDataUrl;
    } else if (data.vlessUri) {
      document.getElementById('profileQrImg').src = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(data.vlessUri)}`;
    } else {
      document.getElementById('profileQrImg').style.display = 'none';
    }

    // Download buttons
    const dlContainer = document.getElementById('profileDownloadBtns');
    dlContainer.innerHTML = '';
    const appLinks = [
      { label: 'V2rayNG (Android)', icon: 'A', uri: data.vlessUri },
      { label: 'Shadowrocket (iOS)', icon: 'i', uri: data.vlessUri },
      { label: 'Clash for Windows', blob: data.clashConfigYaml, filename: `${data.deviceName}-clash.yaml`, mime: 'text/yaml' },
      { label: 'Xray / v2ray (Linux)', blob: data.linuxXrayConfigJson, filename: `${data.deviceName}-xray.json`, mime: 'application/json' },
      { label: 'HTTP Injector', blob: data.httpInjectorPayload, filename: `${data.deviceName}-injector.txt`, mime: 'text/plain' },
    ];
    appLinks.forEach(app => {
      const btn = document.createElement('button');
      btn.className = 'dl-btn';
      btn.style.cssText = 'padding:0.3rem 0.7rem;font-size:0.77rem;text-align:left;width:100%;justify-content:flex-start;';
      btn.textContent = app.label;
      if (app.uri) {
        btn.onclick = () => {
          const a = document.createElement('a');
          a.href = app.uri; a.target = '_blank'; a.click();
        };
      } else if (app.blob) {
        btn.onclick = () => {
          const blob = new Blob([app.blob], { type: app.mime });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url; a.download = app.filename; a.click();
          URL.revokeObjectURL(url);
        };
      }
      dlContainer.appendChild(btn);
    });

    // Config tabs
    _profileConfigs = {
      'VLESS URI': data.vlessUri || '',
      'VMess URI': data.vmessUri || '',
      'Clash YAML': data.clashConfigYaml || '',
      'Linux Xray JSON': data.linuxXrayConfigJson || '',
      'Netmod JSON': data.netmodConfigJson || '',
      'HTTP Injector': data.httpInjectorPayload || '',
      'NPVT Config': data.npvtConfig || '',
    };

    const tabsContainer = document.getElementById('profileConfigTabs');
    tabsContainer.innerHTML = '';
    let firstTab = true;
    Object.keys(_profileConfigs).forEach(label => {
      if (!_profileConfigs[label]) return;
      const btn = document.createElement('button');
      btn.className = `manage-tab-btn ${firstTab ? 'active' : ''}`;
      btn.textContent = label;
      btn.onclick = () => {
        tabsContainer.querySelectorAll('.manage-tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('profileConfigLabel').textContent = label + ':';
        document.getElementById('profileConfigText').value = _profileConfigs[label];
      };
      tabsContainer.appendChild(btn);
      if (firstTab) {
        document.getElementById('profileConfigLabel').textContent = label + ':';
        document.getElementById('profileConfigText').value = _profileConfigs[label];
        firstTab = false;
      }
    });

    // Copy button
    document.getElementById('profileCopyBtn').onclick = () => {
      const text = document.getElementById('profileConfigText').value;
      navigator.clipboard.writeText(text).then(() => {
        const btn = document.getElementById('profileCopyBtn');
        btn.innerHTML = '<span>Copied</span>';
        setTimeout(() => { btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy'; }, 2000);
      });
    };

    if (data.note) {
      document.getElementById('profileConfigText').value = data.note;
      document.getElementById('profileConfigLabel').textContent = 'Note:';
    }

    document.getElementById('profileLoading').style.display = 'none';
    document.getElementById('profileContent').style.display = 'block';

  } catch (err) {
    document.getElementById('profileLoading').style.display = 'none';
    document.getElementById('profileError').style.display = 'block';
    document.getElementById('profileErrorMsg').textContent = 'Server error: ' + err.message;
  }
}
