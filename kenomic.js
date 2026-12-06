// Kenomic Testnet - Termux script (Node + ethers)
// wallet.txt: 1 private key per line. sessions/ dibuat otomatis per akun.
// Akun 1 = wallet pertama (sudah terdaftar, ref QPQPVUW4). Akun 2+ bind ref akun 1.
// Flow design: login -> bind ref -> buat token (identity) -> wizard start (track keni,
// poin activation+referee_bonus masuk di sini) -> confirm semua section -> cek poin.
// Mode 5 launch: deploy on-chain via orchestrator (butuh ~0.03 ETH Sepolia per akun).
// Mode 6 konek X: OAuth X pakai cookies dari akun.txt (per akun X: 2 baris auth_token + ct0,
// pisah baris kosong — format sama kayak dow.js). X terhubung = syarat quest share token card.
// Mode 7 presale: design presale + launch presale on-chain (+500 poin, cap 3/hari).
// Mode 8 keni: kirim 6 pesan ke Keni di percakapan baru (+10 poin, cap 3/hari).
// Mode 9 simulasi: design + jalankan simulasi ekonomi token.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { Wallet } = require('ethers');

const API = 'https://api.kenomic.ai';
const CHAIN_ID = 11155111; // Ethereum Sepolia
const REF_CODE = '599Y2F7S'; // kode akun 1
const X_BEARER = 'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
const DIR = __dirname;
const SESS_DIR = path.join(DIR, 'sessions');
if (!fs.existsSync(SESS_DIR)) fs.mkdirSync(SESS_DIR, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = q => new Promise(r => rl.question(q, r));

function readWallets() {
  const f = path.join(DIR, 'wallet.txt');
  if (!fs.existsSync(f)) { console.log('wallet.txt tidak ditemukan'); process.exit(1); }
  return fs.readFileSync(f, 'utf8').split('\n').map(s => s.trim()).filter(Boolean);
}

function sessPath(i) { return path.join(SESS_DIR, `acct${i + 1}.json`); }

// akun.txt: blok per akun X (2 baris: auth_token, ct0), pisah baris kosong. Format sama kayak dow.js.
function readXAccounts() {
  const f = path.join(DIR, 'akun.txt');
  if (!fs.existsSync(f)) return [];
  const blocks = fs.readFileSync(f, 'utf8').split(/\r?\n\s*\r?\n/);
  return blocks.map((b) => {
    const lines = b.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return lines.length >= 2 ? { auth_token: lines[0], ct0: lines[1] } : null;
  }).filter(Boolean);
}

// email.txt: 1 email per baris, urutan sama kayak wallet.txt (akun 1 = baris 1).
function readEmails() {
  const f = path.join(DIR, 'email.txt');
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').map(s => s.trim());
}

async function api(cookies, url, opts = {}) {
  const cookie = cookies ? Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') : '';
  const headers = { 'Content-Type': 'application/json', 'Referer': 'https://app.kenomic.ai/', 'Origin': 'https://app.kenomic.ai', ...(opts.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  if (cookies && cookies.csrftoken) headers['X-CSRFToken'] = cookies.csrftoken;
  const r = await fetch(API + url, { headers, ...opts });
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, data: d, headers: r.headers };
}

async function login(i, key) {
  const sp = sessPath(i);
  if (fs.existsSync(sp)) {
    try {
      const s = JSON.parse(fs.readFileSync(sp, 'utf8'));
      const me = await api(s.cookies, '/auth/user/me/');
      if (me.status === 200) return s;
    } catch {}
  }
  const w = new Wallet(key);
  const n = await api(null, '/auth/wallet/nonce/', { method: 'POST', body: JSON.stringify({ address: w.address, chain_id: CHAIN_ID }) });
  if (!n.data || !n.data.message) throw new Error('nonce gagal: ' + JSON.stringify(n.data).slice(0, 120));
  const sig = await w.signMessage(n.data.message);
  const v = await api(null, '/auth/wallet/verify/', { method: 'POST', body: JSON.stringify({ message: n.data.message, signature: sig }) });
  if (v.status !== 200) throw new Error('verify gagal: ' + JSON.stringify(v.data).slice(0, 120));
  const raw = v.headers.getSetCookie ? v.headers.getSetCookie() : [v.headers.get('set-cookie')];
  const cookies = {};
  for (const c of raw) { const [kv] = c.split(';'); const ix = kv.indexOf('='); cookies[kv.slice(0, ix).trim()] = kv.slice(ix + 1).trim(); }
  const s = { cookies, address: w.address, pk: v.data.pk, at: new Date().toISOString() };
  fs.writeFileSync(sp, JSON.stringify(s, null, 2), { mode: 0o600 });
  return s;
}

async function bindRef(s, i) {
  if (i === 0) return 'skip (akun 1)';
  const me = await api(s.cookies, '/campaign/me/');
  if (me.data && me.data.referral && me.data.referral.referred_by) return 'sudah: ' + me.data.referral.referred_by;
  const r = await api(s.cookies, '/campaign/referral/', { method: 'POST', body: JSON.stringify({ code: REF_CODE, captured_at: new Date().toISOString() }) });
  return r.status === 201 ? 'bind OK' : 'bind ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 80);
}

// Konek X lewat OAuth Kenomic pakai cookies X (akun.txt). Pola sama kayak doConnectX di dow.js,
// bedanya langkah terakhir: code+state dari redirect dikirim ke /campaign/x/complete/.
async function connectX(s, x) {
  if (!x) return 'skip: tidak ada akun X di akun.txt';
  const a = await api(s.cookies, '/campaign/x/authorize/', { method: 'POST', body: JSON.stringify({ intent: 'link' }) });
  if (!a.data || !a.data.url) return 'authorize gagal ' + a.status + ' ' + JSON.stringify(a.data).slice(0, 100);
  const q = new URL(a.data.url).searchParams.toString();
  const xHeaders = {
    Authorization: `Bearer ${X_BEARER}`,
    'x-csrf-token': x.ct0,
    Cookie: `auth_token=${x.auth_token}; ct0=${x.ct0}`,
    'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36',
  };
  const xa = await fetch(`https://x.com/i/api/2/oauth2/authorize?${q}`, { headers: xHeaders });
  const xaData = await xa.json().catch(() => ({}));
  if (!xaData.auth_code) return 'x authorize gagal ' + xa.status + ' ' + JSON.stringify(xaData).slice(0, 120);
  const xp = await fetch('https://x.com/i/api/2/oauth2/authorize', {
    method: 'POST',
    headers: { ...xHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ approval: true, code: xaData.auth_code }),
  });
  const xpData = await xp.json().catch(() => ({}));
  if (!xpData.redirect_uri) return 'x approve gagal ' + xp.status + ' ' + JSON.stringify(xpData).slice(0, 120);
  const u = new URL(xpData.redirect_uri);
  const code = u.searchParams.get('code');
  const state = u.searchParams.get('state');
  if (!code || !state) return 'redirect tanpa code/state: ' + xpData.redirect_uri.slice(0, 120);
  const c = await api(s.cookies, '/campaign/x/complete/', { method: 'POST', body: JSON.stringify({ code, state }) });
  return c.status === 200 ? 'konek X OK' : 'complete ' + c.status + ' ' + JSON.stringify(c.data).slice(0, 150);
}

const NA = ['Velvet','Crimson','Hollow','Static','Paper','Neon','Rusty','Silent','Golden','Frozen','Electric','Midnight','Amber','Ivory','Cobalt','Scarlet','Misty','Rapid','Atomic','Phantom','Crystal','Frost','Storm','Tidal','Vivid','Lucky','Wild','Calm','Bold','Swift','Solar','Lunar','Cosmic','Rustic','Urban','Noble','Prime','Royal','Grand','Mega','Ultra','Hyper','Turbo','Zenith','Onyx'];
const NB = ['Falcon','Harbor','Meadow','Comet','Lagoon','Summit','Canyon','Willow','Quartz','Voyage','Garden','Monsoon','Tundra','Bazaar','Cascade','Horizon','Jungle','Lantern','Marble','Nomad','Oasis','Pioneer','Ridge','Sahara','Tempest','Umbra','Zephyr','Badger','Otter','Viper','Glacier','Volcano','Desert','Forest','Island','River','Ocean','Valley','Peak','Cliff','Grove','Reef','Dune','Mesa','Fjord'];
const NC = ['Labs','Works','Club','Society','Union','Collective','Syndicate','Assembly','Circle','Order','Guild','House','Studio','Foundry','Atelier'];
function genName(i) {
  const day = Math.floor(Date.now() / 86400000);
  const s = i * 31 + day * 7 + 13;
  const a = NA[s % NA.length];
  const b = NB[(s * 7 + 3) % NB.length];
  const c = NC[(s * 4 + 1) % NC.length];
  const pat = ((s * 2654435761) >>> 0) % 5;
  if (pat === 0) return { name: a + ' ' + b, symbol: (a.slice(0, 2) + b.slice(0, 2)).toUpperCase() };
  if (pat === 1) return { name: a + ' ' + b + ' ' + c, symbol: (a[0] + b[0] + c[0] + b.slice(0, 2)).toUpperCase() };
  if (pat === 2) return { name: b + ' ' + a, symbol: (b.slice(0, 3) + a[0]).toUpperCase() };
  if (pat === 3) return { name: a + b, symbol: (a.slice(0, 2) + b.slice(0, 3)).toUpperCase() };
  const w = (s % 2 === 0) ? b : a;
  return { name: w, symbol: w.slice(0, 4).toUpperCase() };
}

async function cmd(s, cid, type, payload) {
  const st = await api(s.cookies, `/kenomic/agent/conversations/${cid}/commands/?workflow=token_design`);
  const body = { command_id: crypto.randomUUID(), workflow: 'token_design', command_type: type, expected_version: st.data.version, payload };
  return api(s.cookies, `/kenomic/agent/conversations/${cid}/commands/`, { method: 'POST', body: JSON.stringify(body) });
}

async function design(s, i) {
  const { name, symbol } = genName(i);
  const conv = await api(s.cookies, '/kenomic/agent/conversations/', { method: 'POST', body: JSON.stringify({}) });
  if (!conv.data || !conv.data.id) throw new Error('conv gagal');
  const cid = conv.data.id;
  // 1. token identity (buat token)
  let r = await cmd(s, cid, 'wizard.submit_form', { section: 'token_identity', values: { name, symbol, category: 'Memecoin', description: name + ' on Kenomic testnet.', maxSupply: 1000000000, branding: { logo: '', website: '', x: '', telegram: '', discord: '' } }, next_step: 2 });
  if (r.status !== 200) throw new Error('identity ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 100));
  const st = await api(s.cookies, `/kenomic/agent/conversations/${cid}/commands/?workflow=token_design`);
  const tid = st.data.token_id;
  // 2. wizard start (track keni -> poin activation + referee_bonus)
  const t = await api(s.cookies, '/kenomic/agent/task/', { method: 'POST', body: JSON.stringify({ message: '[WIZARD_START:keni]', model: 'medium', reasoning_effort: 'medium', conversation_id: cid, web_search_enabled: false, prompt_mode: 'wizard', prompt_context: { wizard_step: 0, collected_data: {}, design_mode: 'keni' } }) });
  if (t.data && t.data.id) {
    for (let k = 0; k < 30; k++) {
      const p = await api(s.cookies, `/kenomic/agent/task/${t.data.id}/`);
      if (['completed', 'failed', 'error'].includes(p.data.status)) break;
      await sleep(8000);
    }
  }
  // 3. confirm semua section
  async function confirm(section, values, nextStep) {
    const tok = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
    const rr = await cmd(s, cid, 'wizard.confirm_section', { expected_updated_at: tok.data.updated_at, section, values, next_step: nextStep, next_run: { client_request_id: crypto.randomUUID(), client_message_id: crypto.randomUUID(), message: `Continue after confirming ${section}.`, attachment_ids: [], model: 'medium', reasoning_effort: 'medium' } });
    if (rr.status !== 200) console.log(`  confirm ${section} ${rr.status} ${JSON.stringify(rr.data).slice(0, 90)}`);
    return rr;
  }
  await confirm('token_identity', { name, symbol, maxSupply: 1000000000, category: 'Memecoin', description: name + ' on Kenomic testnet.' }, 2);
  { const tok = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
    const rr = await cmd(s, cid, 'wizard.submit_form', { expected_updated_at: tok.data.updated_at, section: 'launch_type', values: { launch_type: 'bonding', opening_price: 0.01, creator_fee_pct: 0 }, next_step: 3 });
    if (rr.status !== 200) console.log(`  launch_type ${rr.status} ${JSON.stringify(rr.data).slice(0, 90)}`); }
  // launch config wajib disimpan terpisah (readiness check "design" baca data.launch, bukan launch_type)
  { const tok = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
    const rr = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`, { method: 'PATCH', body: JSON.stringify({ data: { launch: { launch_type: 'bonding', opening_price: 0.01 } }, expected_updated_at: tok.data.updated_at }) });
    if (rr.status !== 200) console.log(`  launch config ${rr.status} ${JSON.stringify(rr.data).slice(0, 90)}`); }
  await confirm('allocations', { allocations: [
    { id: '1', name: 'Liquidity', category: 'Liquidity', percentage: 1, cliff: 0, vesting: 0, unlockAtTGE: 100 },
    { id: '3', name: 'Community', category: 'Community', percentage: 99, cliff: 0, vesting: 0, unlockAtTGE: 100 },
  ] }, 3);
  await confirm('incentives', { incentivesMechanism: 0, incentivesPercentage: 0 }, 3);
  await confirm('treasury', {}, 3);
  await confirm('review', {}, 4);
  await confirm('vc', { vcRounds: [] }, 5);
  await confirm('growth_revenue', { initialUsers: 1000, marketingExpMonthly: 1000, cacUsd: 1, churnRate: 5, expenditureUserUsd: 10 }, 5);
  await confirm('liquidity', { lp_events: [] }, 5);
  await confirm('market_events', { events: [] }, 5);
  await confirm('env_params', { sweepParams: [] }, 5);
  return { label: `${name} (${symbol}) token#${tid}`, tid, cid, name, symbol };
}


const ORCH = '0x6F9CA5693ca4caBa580b8039d5F65569Fc35d450';
const BASE_ASSET = '0x2d2bF368a991ad05eA7c440D3Ed37999F1C0A001';
const ZERO = '0x0000000000000000000000000000000000000000';
const ORCH_ABI = [
  { type:'function', name:'deploy', stateMutability:'nonpayable', inputs:[{ name:'params', type:'tuple', components:[
    {name:'name',type:'string'},{name:'symbol',type:'string'},{name:'maxSupply',type:'uint256'},{name:'baseAsset',type:'address'},{name:'creatorFeeRecipient',type:'address'},{name:'creatorFeeBps',type:'uint256'},{name:'v4CreatorFeeEnabled',type:'bool'},
    {name:'allocations',type:'tuple[]',components:[{name:'name',type:'string'},{name:'category',type:'uint8'},{name:'beneficiary',type:'address'},{name:'percentage',type:'uint256'},{name:'lockMonths',type:'uint256'},{name:'vestingMonths',type:'uint256'},{name:'tgeBps',type:'uint256'},{name:'disposition',type:'uint8'}]},
    {name:'beneficiaryAcceptances',type:'tuple[]',components:[{name:'beneficiary',type:'address'},{name:'deadline',type:'uint256'},{name:'acceptanceNonce',type:'uint256'}]},
    {name:'presaleEnabled',type:'bool'},{name:'presaleDuration',type:'uint256'},{name:'presaleTickCount',type:'uint8'},{name:'presalePriceMin',type:'uint256'},{name:'presalePriceMax',type:'uint256'},{name:'presaleLockupMax',type:'uint8'},{name:'presaleVestingMax',type:'uint8'},
    {name:'initialBondingPrice',type:'uint256'},{name:'bondingCurveTradingAmount',type:'uint256'},{name:'virtualReserveBase',type:'uint256'},
    {name:'protocolReserveEnabled',type:'bool'},{name:'reserveLifetimeFundingCap',type:'uint256'},{name:'buybackReserveWeightBps',type:'uint256'},{name:'burnReserveWeightBps',type:'uint256'},
    {name:'buybackEnabled',type:'bool'},{name:'buybackMechanism',type:'uint8'},{name:'buybackTrigger',type:'uint8'},{name:'buybackAmount',type:'uint256'},{name:'buybackBurnBps',type:'uint256'},{name:'buybackRemainderDest',type:'uint8'},{name:'buybackAllowPartialFill',type:'bool'},
    {name:'burnEnabled',type:'bool'},{name:'burnMechanism',type:'uint8'},{name:'burnTrigger',type:'uint8'},{name:'burnAmount',type:'uint256'},{name:'burnCap',type:'bool'},{name:'burnCapFloorBps',type:'uint256'},{name:'burnAllowPartialFill',type:'bool'},
    {name:'chainlinkKeeperEnabled',type:'bool'},{name:'swapMaxSlippageBps',type:'uint256'},{name:'firstWindowDeviationBps',type:'uint256'},{name:'subsequentDeviationBps',type:'uint256'},
    {name:'incentivesEnabled',type:'bool'},{name:'incentivesMechanism',type:'uint8'},{name:'incentivesAnnualBps',type:'uint256'},{name:'incentivesTgeBps',type:'uint16'},{name:'incentivesLockMonths',type:'uint8'},{name:'incentivesVestingMonths',type:'uint8'},{name:'incentivesRewardAllocationName',type:'string'},{name:'rewardsClaimWindowSeconds',type:'uint256'},
    {name:'stakingEnabled',type:'bool'},{name:'stakingParams',type:'tuple',components:[{name:'minStakeDuration',type:'uint256'},{name:'maxStakeDuration',type:'uint256'},{name:'unbondingPeriod',type:'uint256'},{name:'earlyExitPenaltyBps',type:'uint256'},{name:'maxStakedSupplyBps',type:'uint256'},{name:'maxStakePerUser',type:'uint256'},{name:'votingPower',type:'bool'},{name:'votingLock',type:'bool'},{name:'minStakeAmount',type:'uint256'},{name:'maxSupply',type:'uint256'},{name:'rewardAllocationName',type:'string'}]},
    {name:'airdropEnabled',type:'bool'},{name:'ownershipModel',type:'uint8'},{name:'multisigAddress',type:'address'},{name:'multisigSigners',type:'address[]'},{name:'multisigThreshold',type:'uint256'},
    {name:'timelockParams',type:'tuple',components:[{name:'minDelay',type:'uint256'},{name:'proposers',type:'address[]'},{name:'executors',type:'address[]'},{name:'admin',type:'address'}]},
    {name:'governanceEnabled',type:'bool'},{name:'governanceParams',type:'tuple',components:[{name:'proposalMode',type:'uint8'},{name:'proposalThreshold',type:'uint256'},{name:'votingEligibility',type:'uint8'}]},
  ]}], outputs:[{ name:'manifest', type:'tuple', components:[{name:'token',type:'address'},{name:'bondingCurve',type:'address'},{name:'priceOracle',type:'address'},{name:'ownershipController',type:'address'},{name:'protocolReserve',type:'address'},{name:'buybackEngine',type:'address'},{name:'burnEngine',type:'address'},{name:'stakingVault',type:'address'},{name:'incentivesController',type:'address'},{name:'rewardsDistributor',type:'address'},{name:'presale',type:'address'},{name:'vestingVaults',type:'address[]'},{name:'airdropVault',type:'address'},{name:'timelockController',type:'address'},{name:'governanceCore',type:'address'},{name:'executionRegistry',type:'address'},{name:'creator',type:'address'},{name:'deployedAt',type:'uint256'},{name:'paramsHash',type:'bytes32'},{name:'state',type:'uint8'}] }] },
  { type:'function', name:'initBondingDirect', stateMutability:'nonpayable', inputs:[{name:'token',type:'address'}], outputs:[] },
  { type:'function', name:'startPresale', stateMutability:'nonpayable', inputs:[{name:'token',type:'address'}], outputs:[] },
];

async function launch(s, key, dz) {
  const { ethers } = require('ethers');
  const wallet = new ethers.Wallet(key);
  const provider = new ethers.JsonRpcProvider('https://ethereum-sepolia-rpc.publicnode.com');
  const bal = await provider.getBalance(wallet.address);
  if (bal < ethers.parseEther('0.02')) return `skip launch: ETH Sepolia kurang (${ethers.formatEther(bal)})`;
  const signer = wallet.connect(provider);
  const orch = new ethers.Contract(ORCH, ORCH_ABI, signer);
  const tid = dz.tid;
  // disclaimer + launch_ops
  const lst = await api(s.cookies, `/kenomic/agent/conversations/${dz.cid}/commands/?workflow=launch`);
  const tok = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
  await api(s.cookies, `/kenomic/agent/conversations/${dz.cid}/commands/`, { method:'POST', body: JSON.stringify({ command_id: crypto.randomUUID(), workflow:'launch', command_type:'launch.accept_disclaimer', expected_version: lst.data.version, payload:{ values:{}, expected_updated_at: tok.data.updated_at } }) });
  const tok2 = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
  const lo = tok2.data.data.launch_ops || {};
  lo.status = 'ready'; lo.network = { chain_id: 11155111 }; lo.confirmed_sections = ['ownership','governance','wallets'];
  lo.ownership = { model:'creator' }; lo.governance = { enabled:false }; lo.wallets = { beneficiaries:{ Community:'' }, beneficiary_acceptance_deadline:'' };
  await api(s.cookies, `/kenomic/agent/tokens/${tid}/`, { method:'PATCH', body: JSON.stringify({ launch_ops: lo, expected_updated_at: tok2.data.updated_at }) });
  const params = {
    name: dz.name, symbol: dz.symbol, maxSupply: 10n**27n,
    baseAsset: BASE_ASSET, creatorFeeRecipient: ZERO, creatorFeeBps: 0n, v4CreatorFeeEnabled: false,
    allocations: [
      { name:'Liquidity', category:6, beneficiary:ZERO, percentage:100n, lockMonths:0n, vestingMonths:0n, tgeBps:0n, disposition:1 },
      { name:'Community', category:3, beneficiary:ZERO, percentage:9880n, lockMonths:0n, vestingMonths:0n, tgeBps:10000n, disposition:1 },
    ],
    beneficiaryAcceptances: [],
    presaleEnabled:false, presaleDuration:0n, presaleTickCount:0, presalePriceMin:0n, presalePriceMax:0n, presaleLockupMax:0, presaleVestingMax:0,
    initialBondingPrice: 10n**15n, bondingCurveTradingAmount: 10n**25n, virtualReserveBase: 10n**10n,
    protocolReserveEnabled:false, reserveLifetimeFundingCap:0n, buybackReserveWeightBps:0n, burnReserveWeightBps:0n,
    buybackEnabled:false, buybackMechanism:0, buybackTrigger:0, buybackAmount:0n, buybackBurnBps:0n, buybackRemainderDest:0, buybackAllowPartialFill:false,
    burnEnabled:false, burnMechanism:0, burnTrigger:0, burnAmount:0n, burnCap:false, burnCapFloorBps:0n, burnAllowPartialFill:false,
    chainlinkKeeperEnabled:false, swapMaxSlippageBps:0n, firstWindowDeviationBps:0n, subsequentDeviationBps:0n,
    incentivesEnabled:true, incentivesMechanism:0, incentivesAnnualBps:1n, incentivesTgeBps:10000, incentivesLockMonths:0, incentivesVestingMonths:0,
    incentivesRewardAllocationName:'Community', rewardsClaimWindowSeconds:2592000n,
    stakingEnabled:false,
    stakingParams:{ minStakeDuration:0n, maxStakeDuration:0n, unbondingPeriod:0n, earlyExitPenaltyBps:0n, maxStakedSupplyBps:0n, maxStakePerUser:0n, votingPower:false, votingLock:false, minStakeAmount:0n, maxSupply:0n, rewardAllocationName:'' },
    airdropEnabled:false, ownershipModel:0, multisigAddress:ZERO, multisigSigners:[], multisigThreshold:0n,
    timelockParams:{ minDelay:0n, proposers:[], executors:[], admin:ZERO },
    governanceEnabled:false, governanceParams:{ proposalMode:0, proposalThreshold:0n, votingEligibility:0 },
  };
  const manifest = await orch.deploy.staticCall(params);
  const expectedToken = manifest[0];
  const calldata = orch.interface.encodeFunctionData('deploy', [params]);
  const rd = await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-readiness/`);
  let r = await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ action:'review', chain_id:11155111, account: wallet.address, expected_token: expectedToken, launch_type:'bonding', orchestrator: ORCH, calldata, revision: rd.data.revision }) });
  if (r.status !== 200) return 'review gagal ' + r.status + ' ' + JSON.stringify(r.data).slice(0,100);
  const review = r.data;
  let proof = null;
  if (review.proof_required) {
    const ch = await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ action:'prepare_challenge', chain_id:11155111, account: wallet.address, expected_token: expectedToken }) });
    proof = { message: ch.data.message, signature: await wallet.signMessage(ch.data.message) };
  }
  r = await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ review_id: review.review_id, action:'prepare', chain_id:11155111, account: wallet.address, expected_token: expectedToken, launch_type:'bonding', orchestrator: ORCH, calldata, ...(proof?{proof}:{}) }) });
  if (r.status !== 200) return 'prepare gagal ' + r.status + ' ' + JSON.stringify(r.data).slice(0,100);
  const opId = r.data.id;
  const tx = await orch.deploy(params);
  await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ id: opId, action:'deploy_hash', hash: tx.hash }) });
  await tx.wait(1);
  const tx2 = await orch.initBondingDirect(expectedToken);
  await tx2.wait(1);
  await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ id: opId, action:'activation_hash', hash: tx2.hash }) });
  // refresh: backend verifikasi on-chain -> op "active", token resmi "deployed" (syarat share token card)
  await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ action:'refresh', id: opId }) });
  return `launch OK token ${expectedToken}`;
}

// ---- Presale (mode 7) ----
// Design presale: launch_type presale + field presale, alokasi Liquidity 7.77 / Presale 30 /
// Community rewards 62.03 (vesting 48). Bentuk ini lolos readiness (terbukti 2026-12-04).
const PRESALE_CFG = { min_price: 0.86, max_price: 0.98, tick_count: 12, duration_days: 11, lockup_months: 6, max_vesting_months: 15, supply_pct: 30 };

async function designPresale(s, i) {
  const { name, symbol } = genName(i);
  const conv = await api(s.cookies, '/kenomic/agent/conversations/', { method: 'POST', body: JSON.stringify({}) });
  if (!conv.data || !conv.data.id) throw new Error('conv gagal');
  const cid = conv.data.id;
  let r = await cmd(s, cid, 'wizard.submit_form', { section: 'token_identity', values: { name, symbol, category: 'Memecoin', description: name + ' on Kenomic testnet.', maxSupply: 1000000000, branding: { logo: '', website: '', x: '', telegram: '', discord: '' } }, next_step: 2 });
  if (r.status !== 200) throw new Error('identity ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 100));
  const st = await api(s.cookies, `/kenomic/agent/conversations/${cid}/commands/?workflow=token_design`);
  const tid = st.data.token_id;
  const t = await api(s.cookies, '/kenomic/agent/task/', { method: 'POST', body: JSON.stringify({ message: '[WIZARD_START:keni]', model: 'medium', reasoning_effort: 'medium', conversation_id: cid, web_search_enabled: false, prompt_mode: 'wizard', prompt_context: { wizard_step: 0, collected_data: {}, design_mode: 'keni' } }) });
  if (t.data && t.data.id) {
    for (let k = 0; k < 30; k++) {
      const p = await api(s.cookies, `/kenomic/agent/task/${t.data.id}/`);
      if (['completed', 'failed', 'error'].includes(p.data.status)) break;
      await sleep(8000);
    }
  }
  async function confirm(section, values, nextStep) {
    const tok = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
    const rr = await cmd(s, cid, 'wizard.confirm_section', { expected_updated_at: tok.data.updated_at, section, values, next_step: nextStep, next_run: { client_request_id: crypto.randomUUID(), client_message_id: crypto.randomUUID(), message: `Continue after confirming ${section}.`, attachment_ids: [], model: 'medium', reasoning_effort: 'medium' } });
    if (rr.status !== 200) console.log(`  confirm ${section} ${rr.status} ${JSON.stringify(rr.data).slice(0, 90)}`);
    return rr;
  }
  await confirm('token_identity', { name, symbol, maxSupply: 1000000000, category: 'Memecoin', description: name + ' on Kenomic testnet.' }, 2);
  { const tok = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
    const rr = await cmd(s, cid, 'wizard.submit_form', { expected_updated_at: tok.data.updated_at, section: 'launch_type', values: { launch_type: 'presale', creator_fee_pct: 0, presale: PRESALE_CFG }, next_step: 3 });
    if (rr.status !== 200) console.log(`  launch_type ${rr.status} ${JSON.stringify(rr.data).slice(0, 90)}`); }
  { const tok = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
    const rr = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`, { method: 'PATCH', body: JSON.stringify({ data: { launch: { launch_type: 'presale', creator_fee_pct: 0, presale: PRESALE_CFG } }, expected_updated_at: tok.data.updated_at }) });
    if (rr.status !== 200) console.log(`  launch config ${rr.status} ${JSON.stringify(rr.data).slice(0, 90)}`); }
  await confirm('allocations', { allocations: [
    { id: '1', name: 'Liquidity', category: 'Liquidity', percentage: 7.77, cliff: 0, vesting: 0, unlockAtTGE: 100 },
    { id: '2', name: 'Presale', category: 'Presale', percentage: 30, cliff: 0, vesting: 0, unlockAtTGE: 0 },
    { id: '3', name: 'Community rewards', category: 'Community', percentage: 62.03, cliff: 0, vesting: 48, unlockAtTGE: 0 },
  ] }, 3);
  await confirm('incentives', { incentivesMechanism: 0, incentivesPercentage: 0 }, 3);
  await confirm('treasury', {}, 3);
  await confirm('review', {}, 4);
  await confirm('vc', { vcRounds: [] }, 5);
  await confirm('growth_revenue', { initialUsers: 1000, marketingExpMonthly: 1000, cacUsd: 1, churnRate: 5, expenditureUserUsd: 10 }, 5);
  await confirm('liquidity', { lp_events: [] }, 5);
  await confirm('market_events', { events: [] }, 5);
  await confirm('env_params', { sweepParams: [] }, 5);
  return { label: `${name} (${symbol}) token#${tid}`, tid, cid, name, symbol };
}

async function launchPresale(s, key, dz) {
  const { ethers } = require('ethers');
  const wallet = new ethers.Wallet(key);
  const provider = new ethers.JsonRpcProvider('https://ethereum-sepolia-rpc.publicnode.com');
  const bal = await provider.getBalance(wallet.address);
  if (bal < ethers.parseEther('0.005')) return `skip presale: ETH Sepolia kurang (${ethers.formatEther(bal)})`;
  const signer = wallet.connect(provider);
  const orch = new ethers.Contract(ORCH, ORCH_ABI, signer);
  const tid = dz.tid;
  const lst = await api(s.cookies, `/kenomic/agent/conversations/${dz.cid}/commands/?workflow=launch`);
  const tok = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
  await api(s.cookies, `/kenomic/agent/conversations/${dz.cid}/commands/`, { method:'POST', body: JSON.stringify({ command_id: crypto.randomUUID(), workflow:'launch', command_type:'launch.accept_disclaimer', expected_version: lst.data.version, payload:{ values:{}, expected_updated_at: tok.data.updated_at } }) });
  const tok2 = await api(s.cookies, `/kenomic/agent/tokens/${tid}/`);
  const lo = tok2.data.data.launch_ops || {};
  lo.status = 'ready'; lo.network = { chain_id: 11155111 }; lo.confirmed_sections = ['ownership','governance','wallets'];
  lo.ownership = { model:'creator' }; lo.governance = { enabled:false }; lo.wallets = { beneficiaries:{ 'Community rewards':'' }, beneficiary_acceptance_deadline:'' };
  await api(s.cookies, `/kenomic/agent/tokens/${tid}/`, { method:'PATCH', body: JSON.stringify({ launch_ops: lo, expected_updated_at: tok2.data.updated_at }) });
  // Params terbukti (dari presale asli on-chain, fee 0, recipient = wallet sendiri):
  const params = {
    name: dz.name, symbol: dz.symbol, maxSupply: 10n**27n,
    baseAsset: BASE_ASSET, creatorFeeRecipient: wallet.address, creatorFeeBps: 0n, v4CreatorFeeEnabled: false,
    allocations: [
      { name:'Liquidity', category:6, beneficiary:ZERO, percentage:777n, lockMonths:0n, vestingMonths:0n, tgeBps:0n, disposition:1 },
      { name:'Presale', category:8, beneficiary:ZERO, percentage:3000n, lockMonths:0n, vestingMonths:0n, tgeBps:0n, disposition:1 },
      { name:'Community rewards', category:3, beneficiary:ZERO, percentage:6203n, lockMonths:0n, vestingMonths:48n, tgeBps:0n, disposition:1 },
    ],
    beneficiaryAcceptances: [],
    presaleEnabled:true, presaleDuration:950400n, presaleTickCount:12, presalePriceMin:860000n, presalePriceMax:980000n, presaleLockupMax:6, presaleVestingMax:15,
    initialBondingPrice: 0n, bondingCurveTradingAmount: 777n * 10n**23n, virtualReserveBase: 10n**11n,
    protocolReserveEnabled:false, reserveLifetimeFundingCap:0n, buybackReserveWeightBps:0n, burnReserveWeightBps:0n,
    buybackEnabled:false, buybackMechanism:0, buybackTrigger:0, buybackAmount:0n, buybackBurnBps:0n, buybackRemainderDest:0, buybackAllowPartialFill:false,
    burnEnabled:false, burnMechanism:0, burnTrigger:0, burnAmount:0n, burnCap:false, burnCapFloorBps:0n, burnAllowPartialFill:false,
    chainlinkKeeperEnabled:false, swapMaxSlippageBps:0n, firstWindowDeviationBps:0n, subsequentDeviationBps:0n,
    incentivesEnabled:true, incentivesMechanism:0, incentivesAnnualBps:1n, incentivesTgeBps:0, incentivesLockMonths:0, incentivesVestingMonths:48,
    incentivesRewardAllocationName:'Community rewards', rewardsClaimWindowSeconds:0n,
    stakingEnabled:true,
    stakingParams:{ minStakeDuration:0n, maxStakeDuration:31536000n, unbondingPeriod:604800n, earlyExitPenaltyBps:0n, maxStakedSupplyBps:10000n, maxStakePerUser:0n, votingPower:false, votingLock:false, minStakeAmount:10n**18n, maxSupply:0n, rewardAllocationName:'' },
    airdropEnabled:false, ownershipModel:0, multisigAddress:ZERO, multisigSigners:[], multisigThreshold:0n,
    timelockParams:{ minDelay:0n, proposers:[], executors:[], admin:ZERO },
    governanceEnabled:false, governanceParams:{ proposalMode:0, proposalThreshold:0n, votingEligibility:0 },
  };
  // staticCall presale butuh gas besar (~69M); RPC kadang cap -> coba sampai 3x
  let expectedToken = null;
  for (let a = 0; a < 3 && !expectedToken; a++) {
    try { const manifest = await orch.deploy.staticCall(params, { gasLimit: 80000000n }); expectedToken = manifest[0]; }
    catch (e) { console.log(`  staticCall coba ${a + 1} gagal, ulangi...`); await sleep(3000); }
  }
  if (!expectedToken) return 'presale gagal: staticCall selalu revert (cap gas RPC)';
  const calldata = orch.interface.encodeFunctionData('deploy', [params]);
  const rd = await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-readiness/`);
  let r = await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ action:'review', chain_id:11155111, account: wallet.address, expected_token: expectedToken, launch_type:'presale', orchestrator: ORCH, calldata, revision: rd.data.revision }) });
  if (r.status !== 200) return 'review presale gagal ' + r.status + ' ' + JSON.stringify(r.data).slice(0,100);
  const review = r.data;
  let proof = null;
  if (review.proof_required) {
    const ch = await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ action:'prepare_challenge', chain_id:11155111, account: wallet.address, expected_token: expectedToken }) });
    proof = { message: ch.data.message, signature: await wallet.signMessage(ch.data.message) };
  }
  r = await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ review_id: review.review_id, action:'prepare', chain_id:11155111, account: wallet.address, expected_token: expectedToken, launch_type:'presale', orchestrator: ORCH, calldata, ...(proof?{proof}:{}) }) });
  if (r.status !== 200) return 'prepare presale gagal ' + r.status + ' ' + JSON.stringify(r.data).slice(0,100);
  const opId = r.data.id;
  const tx = await orch.deploy(params, { gasLimit: 75000000n });
  await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ id: opId, action:'deploy_hash', hash: tx.hash }) });
  await tx.wait(1);
  const tx2 = await orch.startPresale(expectedToken);
  await tx2.wait(1);
  await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ id: opId, action:'activation_hash', hash: tx2.hash }) });
  await api(s.cookies, `/kenomic/agent/tokens/${tid}/launch-operation/`, { method:'POST', body: JSON.stringify({ action:'refresh', id: opId }) });
  return `presale OK token ${expectedToken}`;
}

// ---- Keni session (mode 8): 15 pesan di percakapan baru = +30 poin full (10 poin per 5 pesan, cap 3/hari) ----
// Pesan chat Keni: random, beda tiap akun + beda tiap run (seed akun + hari + salt run).
const RUN_SALT = Math.floor(Math.random() * 1e9);
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function keniMessages(i) {
  const day = Math.floor(Date.now() / 86400000);
  const r = rng(i * 1000003 + day * 97 + RUN_SALT);
  const pick = arr => arr[Math.floor(r() * arr.length)];
  const topics = ['a meme coin', 'a gaming token', 'a utility token', 'a DeFi token', 'a community token', 'an AI agent token', 'a DAO token', 'a fan token'];
  const qs = [
    'What makes a good tokenomics model?', 'How do bonding curves work in practice?', 'Any tips for a first launch?',
    'How much liquidity should a new token have?', 'What supply range works best for beginners?', 'How do presales differ from bonding launches?',
    'What should I check before launching?', 'How do I avoid a token dying after launch?', 'What does graduation mean on a curve?',
    'How do creator fees work?', 'What allocation split do you recommend?', 'How important is a good token name?',
    'What mistakes do first-time launchers make?', 'How does vesting affect price?', 'What is a virtual reserve?',
    'How do I pick an opening price?', 'What makes people buy a new token?', 'How can I test my token before launch?',
  ];
  const shuffled = qs.slice().sort(() => r() - 0.5);
  const msgs = [
    pick(['Hi Keni, ', 'Hey Keni, ', 'Hello Keni, ', 'Keni, quick question: ']) + pick([`I am thinking about launching ${pick(topics)}.`, `I want to design ${pick(topics)} today.`, `can you help me plan ${pick(topics)}?`, `I am new here and curious about ${pick(topics)}.`]),
    ...shuffled.slice(0, 13),
    pick(['Thanks, that helps!', 'Got it, thanks Keni.', 'Appreciate the help!', 'Nice, I will try that.', 'Thanks, very clear.']),
  ];
  return msgs;
}

async function keniSession(s, i) {
  const conv = await api(s.cookies, '/kenomic/agent/conversations/', { method: 'POST', body: JSON.stringify({}) });
  if (!conv.data || !conv.data.id) return 'keni gagal: conv ' + conv.status;
  const cid = conv.data.id;
  const msgs = keniMessages(i);
  let ok = 0;
  for (const m of msgs) {
    const run = await api(s.cookies, '/kenomic/agent/runs/', { method: 'POST', body: JSON.stringify({ client_request_id: crypto.randomUUID(), client_message_id: crypto.randomUUID(), conversation_id: cid, message: m, model: 'medium', reasoning_effort: 'medium', web_search_enabled: false, launcher_chain_id: CHAIN_ID }) });
    if (run.status !== 201) { console.log(`  keni run gagal ${run.status}`); continue; }
    const runId = run.data.run_id;
    let after = 0, done = false;
    for (let k = 0; k < 15 && !done; k++) {
      await sleep(6000);
      const ev = await api(s.cookies, `/kenomic/agent/runs/${runId}/events/?after_sequence=${after}`);
      for (const e of ev.data.events || []) { after = Math.max(after, e.sequence || 0); if (e.type === 'run.completed' || e.type === 'run.failed') done = true; }
    }
    if (done) ok++;
    await sleep(2000);
  }
  return `keni: ${ok}/${msgs.length} pesan selesai`;
}

// ---- Simulasi (mode 9): POST /kenomic/simulations/ ----
// system_params minimal yang lolos validasi: max_supply + listing_price + alokasi
// pool_allocation (Liquidity) + ecosystem_allocation (Community) total harus 100.
async function simulation(s, tid) {
  const r = await api(s.cookies, '/kenomic/simulations/', { method: 'POST', body: JSON.stringify({ token_id: tid, system_params: { max_supply: 1000000000, listing_price: 0.01, pool_allocation: 1, ecosystem_allocation: 99 } }) });
  if (r.status === 201) return `simulasi dibuat id ${r.data.pk || r.data.id} (antre, hasil belakangan)`;
  if (r.status === 429) return 'simulasi penuh (429), coba lagi nanti';
  if (r.status === 409) return 'simulasi token ini sudah jalan (409)';
  return 'simulasi gagal ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 120);
}

async function points(s) {
  const me = await api(s.cookies, '/campaign/me/');
  if (me.status !== 200) return 'poin gagal ' + me.status;
  const done = (me.data.quests || []).filter(q => q.done).map(q => q.code).join(',');
  return `poin ${me.data.total_points} rank ${me.data.rank} [${done}]`;
}

async function connectEmail(s, email) {
  const me0 = await api(s.cookies, '/campaign/me/');
  if (me0.status === 200 && me0.data.multiplier && me0.data.multiplier.email_linked) return `email udah ke-link (${me0.data.email})`;
  if (!email) email = (await ask('email: ')).trim();
  if (!email) return 'email kosong, skip';
  const send = await api(s.cookies, '/campaign/email/', { method: 'POST', body: JSON.stringify({ email }) });
  if (send.status !== 202 && send.status !== 200) return `kirim kode gagal ${send.status} ${JSON.stringify(send.data).slice(0, 120)}`;
  console.log(`kode dikirim ke ${email}`);
  const code = (await ask('kode dari inbox: ')).trim();
  if (!code) return 'kode kosong, skip';
  const ver = await api(s.cookies, '/campaign/email/', { method: 'POST', body: JSON.stringify({ code }) });
  if (ver.status !== 200) return `verifikasi gagal ${ver.status} ${JSON.stringify(ver.data).slice(0, 120)}`;
  return `email ke-link ${ver.data.email} multiplier ${ver.data.multiplier}x`;
}

// ---- Trading (mode 11): mint K2USD + buy/sell di bonding curve ----
// K2USD = Kenomic Test Dollar 2 (mint publik, max 50.000/mint). Curve buy/sell
// (token, amountIn, minOut, recipient). Token target: token yg baru aja di-trade
// orang di curve (scan block terakhir), fallback IEMBE.
const K2USD_ADDR = '0x4EeF93356089c7997528b764cbd937416c259D61';
const CURVE_ADDR = '0x11935f80d8986cC9DEeEb97fa0D4C398A2504c81';
const ERC20_ABI = ['function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)', 'function mint(address,uint256)', 'function symbol() view returns (string)'];
const CURVE_ABI = ['function buy(address,uint256,uint256,address) returns (uint256)', 'function sell(address,uint256,uint256,address) returns (uint256)'];

async function discoverToken(provider) {
  const latest = await provider.getBlockNumber();
  for (let b = latest; b > latest - 250; b--) {
    const block = await provider.getBlock(b, true).catch(() => null);
    if (!block) continue;
    for (const tx of block.prefetchedTransactions || []) {
      if (tx.to && tx.to.toLowerCase() === CURVE_ADDR.toLowerCase() && tx.data.startsWith('0x3f60b633')) return '0x' + tx.data.slice(34, 74);
    }
  }
  return '0xAF79aD251d9bDF3835e4CCf6903c3192933DE8a9';
}

async function tradeMode(key, tokenAddr, volumeTarget) {
  const provider = new ethers.JsonRpcProvider('https://ethereum-sepolia-rpc.publicnode.com');
  const w = new ethers.Wallet(key, provider);
  const eth = await provider.getBalance(w.address);
  if (eth < ethers.parseEther('0.002')) return `trade skip: ETH sepolia kurang (${ethers.formatEther(eth)})`;
  const k2 = new ethers.Contract(K2USD_ADDR, ERC20_ABI, w);
  const curve = new ethers.Contract(CURVE_ADDR, CURVE_ABI, w);
  const tok = new ethers.Contract(tokenAddr, ERC20_ABI, w);
  let bal = await k2.balanceOf(w.address);
  const need = volumeTarget > 0 ? 6000n * 1000000n : 100n * 1000000n;
  if (bal < need) { const m = await k2.mint(w.address, 50000n * 1000000n); await m.wait(); bal = await k2.balanceOf(w.address); }
  if ((await k2.allowance(w.address, CURVE_ADDR)) < bal) { const a = await k2.approve(CURVE_ADDR, ethers.MaxUint256); await a.wait(); }
  if ((await tok.allowance(w.address, CURVE_ADDR)) === 0n) { const a = await tok.approve(CURVE_ADDR, ethers.MaxUint256); await a.wait(); }
  const sym = await tok.symbol().catch(() => '?');
  const b0 = await curve.buy(tokenAddr, 10n * 1000000n, 0n, w.address); await b0.wait();
  let vol = 10;
  console.log(`  trade: buy 10 K2USD ${sym} ok`);
  while (vol < volumeTarget) {
    bal = await k2.balanceOf(w.address);
    if (bal < 5000n * 1000000n) { const m = await k2.mint(w.address, 50000n * 1000000n); await m.wait(); }
    const bb = await curve.buy(tokenAddr, 5000n * 1000000n, 0n, w.address); await bb.wait();
    vol += 5000;
    const tb = await tok.balanceOf(w.address);
    const before = await k2.balanceOf(w.address);
    const ss = await curve.sell(tokenAddr, tb, 0n, w.address); await ss.wait();
    const after = await k2.balanceOf(w.address);
    vol += Number(ethers.formatUnits(after - before, 6));
    console.log(`  trade: cycle buy+sell ok, volume ~${Math.round(vol)}`);
  }
  return `trade ${sym} selesai, volume ~${Math.round(vol)} K2USD`;
}

async function runAccount(i, key, mode, xAccounts, emails, tradeCtx) {
  const tag = `akun ${i + 1}`;
  try {
    const s = await login(i, key);
    console.log(`${tag} login OK ${s.address.slice(0, 10)}...`);
    if (mode === 6) { try { console.log(`${tag} ${await connectX(s, xAccounts[i])}`); } catch (e) { console.log(`${tag} konek X gagal: ${e.message}`); } return; }
    if (mode === 8) { try { console.log(`${tag} ${await keniSession(s, i)}`); } catch (e) { console.log(`${tag} keni gagal: ${e.message}`); } console.log(`${tag} ${await points(s)}`); return; }
    if (mode === 10) { try { console.log(`${tag} ${await connectEmail(s, emails && emails[i])}`); } catch (e) { console.log(`${tag} konek email gagal: ${e.message}`); } return; }
    if (mode === 11) { try { console.log(`${tag} ${await tradeMode(key, tradeCtx.token, tradeCtx.volume)}`); } catch (e) { console.log(`${tag} trade gagal: ${e.message}`); } console.log(`${tag} ${await points(s)}`); return; }
    if (mode === 1 || mode === 4) console.log(`${tag} ref: ${await bindRef(s, i)}`);
    if (mode === 1 || mode === 3 || mode === 4 || mode === 5 || mode === 9) { try { const dz = await design(s, i); console.log(`${tag} design: ${dz.label}`); s._design = dz; } catch (e) { console.log(`${tag} design gagal: ${e.message}`); } }
    if (mode === 7) { try { const dz = await designPresale(s, i); console.log(`${tag} design presale: ${dz.label}`); s._design = dz; } catch (e) { console.log(`${tag} design presale gagal: ${e.message}`); } }
    if (mode === 5 && s._design) { try { console.log(`${tag} ${await launch(s, key, s._design)}`); } catch (e) { console.log(`${tag} launch gagal: ${e.message}`); } }
    if (mode === 7 && s._design) { try { console.log(`${tag} ${await launchPresale(s, key, s._design)}`); } catch (e) { console.log(`${tag} presale gagal: ${e.message}`); } }
    if (mode === 9 && s._design) { try { console.log(`${tag} ${await simulation(s, s._design.tid)}`); } catch (e) { console.log(`${tag} simulasi gagal: ${e.message}`); } }
    if (mode === 2 || mode === 4 || mode === 5 || mode === 7 || mode === 9) console.log(`${tag} ${await points(s)}`);
  } catch (e) {
    console.log(`${tag} ERROR: ${e.message}`);
  }
}

(async () => {
  const keys = readWallets();
  console.log(`wallet: ${keys.length} akun`);
  console.log('Pilih akun:');
  console.log('1. 1 akun');
  console.log('2. semua');
  console.log('3. dari akun X sampai akhir');
  const pick = (await ask('> ')).trim();
  let range = [];
  if (pick === '1') { const n = parseInt(await ask('akun ke-: '), 10); range = [n - 1]; }
  else if (pick === '3') { const n = parseInt(await ask('mulai dari akun ke-: '), 10); range = keys.map((_, i) => i).filter(i => i >= n - 1); }
  else range = keys.map((_, i) => i);
  console.log('Mode:');
  console.log('1. setup (login + ref + design)');
  console.log('2. cek poin');
  console.log('3. design aja');
  console.log('4. semua (setup + poin)');
  console.log('5. launch (design + launch on-chain, butuh ETH Sepolia)');
  console.log('6. konek X (butuh akun.txt)');
  console.log('7. presale (design presale + launch presale, +500 poin)');
  console.log('8. keni (15 pesan ke Keni, +30 poin full)');
  console.log('9. simulasi (design + simulasi ekonomi)');
  console.log('10. konek email (butuh email.txt)');
  console.log('11. trade (mint K2USD + buy/sell token)');
  const mode = parseInt(await ask('> '), 10);
  let tradeCtx = null;
  if (mode === 11) {
    const v = parseInt(await ask('volume per akun (K2USD, 0 = cuma first trade): '), 10);
    tradeCtx = { volume: isNaN(v) ? 0 : v, token: null };
  }
  if (mode !== 10) rl.close();
  const xAccounts = mode === 6 ? readXAccounts() : [];
  if (mode === 6) console.log(`akun X: ${xAccounts.length}`);
  const emails = mode === 10 ? readEmails() : [];
  if (mode === 10) console.log(`email: ${emails.filter(Boolean).length}`);
  if (mode === 11) {
    const provider = new ethers.JsonRpcProvider('https://ethereum-sepolia-rpc.publicnode.com');
    tradeCtx.token = await discoverToken(provider);
    console.log(`token target: ${tradeCtx.token}`);
  }
  for (const i of range) { await runAccount(i, keys[i], mode, xAccounts, emails, tradeCtx); await sleep(1500); }
  if (mode === 10) rl.close();
  console.log('selesai');
})();
