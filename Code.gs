/**
 * Area Listing Viewer
 * Backend Google Apps Script untuk sumber Google Sheets.
 *
 * Prinsip keamanan:
 * - read-only terhadap data sumber;
 * - gagal tertutup jika identitas/konfigurasi akses tidak tersedia;
 * - hanya mengirim data satu area unit pada setiap permintaan;
 * - tidak mencatat nama atau teks pencarian.
 */

const APP_DEFAULTS = Object.freeze({
  APP_NAME: 'Area Listing Viewer',
  ORGANIZATION_NAME: 'kantor wilayah',
  APP_VERSION: '1.0.0',
  SOURCE_SPREADSHEET_ID: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIj',
  MASTER_SHEET_NAME: 'Sheet1',
  DATA_SHEET_NAME: 'Sheet2',
  CACHE_SECONDS: 300,
  TIME_ZONE: 'Asia/Makassar'
});

const DATA_HEADERS = Object.freeze({
  ID: 'ID area unit',
  DISTRICT: 'Kecamatan',
  VILLAGE: 'Kelurahan',
  AREA_NAME: 'Nama area unit',
  ORDER: 'Household Seq',
  NAME: 'Nama'
});

const MASTER_HEADERS = Object.freeze({
  ID: 'idarea',
  AREA_NAME: 'Nama area unit',
  DISTRICT: 'Kec',
  VILLAGE: 'Kelurahan'
});

const CATEGORY_HEADERS = Object.freeze([
  'Tanaman Pangan',
  'Hortikultura',
  'Perkebunan',
  'Peternakan',
  'Perikanan',
  'Kehutanan',
  'Jasa Agricultural'
]);

function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle(APP_DEFAULTS.APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

function include_(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Portal area unit')
    .addItem('Inisialisasi aplikasi', 'initializeApplication')
    .addItem('Validasi data sekarang', 'validateApplication')
    .addItem('Bersihkan cache metadata', 'clearMetadataCache')
    .addToUi();
}

/**
 * Jalankan sekali dari editor sebelum deployment pertama.
 * Setelah berhasil, INITIALIZED dikunci agar tidak dapat diambil alih melalui web app.
 */
function initializeApplication() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('INITIALIZED') === 'TRUE') {
    throw new Error('Aplikasi sudah diinisialisasi. Ubah konfigurasi melalui Script Properties.');
  }

  const actorEmail = normalizeEmail_(Session.getActiveUser().getEmail());
  if (!actorEmail) {
    throw new Error('Identitas akun tidak tersedia. Jalankan dari editor Apps Script memakai akun resmi.');
  }

  // Validasi dilakukan sebelum penguncian. Jika sumber bermasalah,
  // admin masih dapat memperbaiki konfigurasi lalu menjalankan ulang.
  const report = validateWorkbook_();

  props.setProperties({
    INITIALIZED: 'TRUE',
    SPREADSHEET_ID: APP_DEFAULTS.SOURCE_SPREADSHEET_ID,
    MASTER_SHEET_NAME: APP_DEFAULTS.MASTER_SHEET_NAME,
    DATA_SHEET_NAME: APP_DEFAULTS.DATA_SHEET_NAME,
    APP_NAME: APP_DEFAULTS.APP_NAME,
    ORGANIZATION_NAME: APP_DEFAULTS.ORGANIZATION_NAME,
    APP_VERSION: APP_DEFAULTS.APP_VERSION,
    ADMIN_EMAILS: actorEmail,
    ALLOWED_EMAILS: actorEmail,
    ALLOWED_DOMAINS: '',
    TRUST_RESTRICTED_DEPLOYMENT: 'FALSE'
  }, false);

  saveValidationReport_(report);
  clearMetadataCache_();

  SpreadsheetApp.getUi().alert(
    'Inisialisasi selesai',
    'Aplikasi terhubung ke sumber data. Buka Project Settings > Script Properties untuk menambahkan akun/domain yang diizinkan sebelum deployment.',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function validateApplication() {
  const user = authorizeUser_({ requireAdmin: true });
  const report = validateWorkbook_();
  saveValidationReport_(report);
  clearMetadataCache_();
  SpreadsheetApp.getUi().alert(
    'Validasi data selesai',
    buildValidationMessage_(report) + '\n\nDijalankan oleh: ' + user.email,
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function clearMetadataCache() {
  authorizeUser_({ requireAdmin: true });
  clearMetadataCache_();
  SpreadsheetApp.getUi().alert('Cache metadata telah dibersihkan.');
}

// Hanya fungsi api* berikut yang dimaksudkan untuk dipanggil dari browser.
function apiGetBootstrap() {
  return executeApi_('BOOTSTRAP', false, function(user) {
    const metadata = getBootstrapMetadata_();
    return {
      app: {
        name: getConfig_('APP_NAME'),
        organization: getConfig_('ORGANIZATION_NAME'),
        version: getConfig_('APP_VERSION')
      },
      user: user,
      metadata: metadata,
      lastValidatedAt: getConfig_('LAST_VALIDATED_AT', '')
    };
  });
}

function apiGetAreaRecords(idArea) {
  return executeApi_('VIEW_AREA', false, function() {
    return getAreaRecords_(idArea);
  });
}

function apiGetDataStatus() {
  return executeApi_('VIEW_STATUS', true, function() {
    const saved = getSavedValidationReport_();
    return saved || validateWorkbook_();
  });
}

function apiRefreshDataStatus() {
  return executeApi_('REFRESH_STATUS', true, function() {
    const report = validateWorkbook_();
    saveValidationReport_(report);
    clearMetadataCache_();
    return report;
  });
}

function executeApi_(action, requireAdmin, callback) {
  const requestId = Utilities.getUuid().slice(0, 8).toUpperCase();
  try {
    const user = authorizeUser_({ requireAdmin: requireAdmin });
    const data = callback(user);
    console.info(JSON.stringify({ requestId: requestId, action: action, status: 'SUCCESS' }));
    return { ok: true, data: data, requestId: requestId };
  } catch (error) {
    const code = error && error.appCode ? error.appCode : 'INTERNAL_ERROR';
    const publicMessage = getPublicErrorMessage_(code);
    console.error(JSON.stringify({
      requestId: requestId,
      action: action,
      status: 'FAILED',
      code: code,
      detail: String(error && error.message ? error.message : error)
    }));
    return {
      ok: false,
      error: { code: code, message: publicMessage },
      requestId: requestId
    };
  }
}

function authorizeUser_(options) {
  const requireAdmin = Boolean(options && options.requireAdmin);
  const props = PropertiesService.getScriptProperties();

  if (props.getProperty('INITIALIZED') !== 'TRUE') {
    throw appError_('NOT_INITIALIZED', 'Script Properties belum diinisialisasi.');
  }

  const email = normalizeEmail_(Session.getActiveUser().getEmail());
  const trustRestrictedDeployment = props.getProperty('TRUST_RESTRICTED_DEPLOYMENT') === 'TRUE';
  const adminEmails = parseList_(props.getProperty('ADMIN_EMAILS'));
  const allowedEmails = parseList_(props.getProperty('ALLOWED_EMAILS'));
  const allowedDomains = parseList_(props.getProperty('ALLOWED_DOMAINS'));

  if (!email) {
    if (!trustRestrictedDeployment || requireAdmin) {
      throw appError_('IDENTITY_UNAVAILABLE', 'Email pengguna tidak tersedia dalam konteks deployment.');
    }
    return { email: 'Akun instansi terautentikasi', role: 'viewer', identityVerified: false };
  }

  const domain = email.indexOf('@') >= 0 ? email.split('@').pop() : '';
  const isAdmin = adminEmails.indexOf(email) >= 0;
  const isAllowed = isAdmin || allowedEmails.indexOf(email) >= 0 || allowedDomains.indexOf(domain) >= 0;

  if (!isAllowed) {
    throw appError_('ACCESS_DENIED', 'Akun tidak terdapat pada konfigurasi akses.');
  }
  if (requireAdmin && !isAdmin) {
    throw appError_('ADMIN_REQUIRED', 'Fungsi ini hanya tersedia untuk admin.');
  }

  return { email: email, role: isAdmin ? 'admin' : 'viewer', identityVerified: true };
}

function getBootstrapMetadata_() {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'portal-area:metadata:v1';
  const cached = cache.get(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (ignore) {
      cache.remove(cacheKey);
    }
  }

  const master = loadMasterRecords_();
  const countMap = countValidRecordsByArea_();
  const districtMap = {};

  master.forEach(function(item) {
    if (!districtMap[item.district]) districtMap[item.district] = {};
    if (!districtMap[item.district][item.village]) districtMap[item.district][item.village] = [];
    districtMap[item.district][item.village].push({
      id: item.id,
      name: item.areaName,
      count: countMap[item.id] || 0
    });
  });

  const districts = Object.keys(districtMap).sort(sortText_).map(function(districtName) {
    const villages = Object.keys(districtMap[districtName]).sort(sortText_).map(function(villageName) {
      return {
        name: villageName,
        area: districtMap[districtName][villageName].sort(function(a, b) {
          return sortText_(a.name, b.name) || sortText_(a.id, b.id);
        })
      };
    });
    return { name: districtName, villages: villages };
  });

  const metadata = {
    districts: districts,
    totalArea: master.length,
    totalValidRecords: master.reduce(function(sum, item) { return sum + (countMap[item.id] || 0); }, 0)
  };

  cache.put(cacheKey, JSON.stringify(metadata), APP_DEFAULTS.CACHE_SECONDS);
  return metadata;
}

function getAreaRecords_(rawId) {
  const idArea = normalizeAreaId_(rawId);
  if (!/^\d{10,20}$/.test(idArea)) {
    throw appError_('INVALID_AREA', 'Format ID area unit tidak valid.');
  }

  const master = loadMasterRecords_();
  const masterById = {};
  master.forEach(function(item) { masterById[item.id] = item; });
  const area = masterById[idArea];
  if (!area) throw appError_('AREA_NOT_FOUND', 'ID area unit tidak ditemukan pada master.');

  const table = readSheetTable_(getConfig_('DATA_SHEET_NAME'));
  const headerMap = requireHeaders_(table.headers, requiredDataHeaders_(), 'data utama');
  const records = [];

  table.rows.forEach(function(row) {
    const rowId = normalizeAreaId_(row[headerMap[normalizeHeader_(DATA_HEADERS.ID)]]);
    if (rowId !== idArea) return;

    const order = normalizeOrder_(row[headerMap[normalizeHeader_(DATA_HEADERS.ORDER)]]);
    const name = cleanText_(row[headerMap[normalizeHeader_(DATA_HEADERS.NAME)]]);
    if (!order || !name) return;

    const categories = CATEGORY_HEADERS.filter(function(category) {
      const value = cleanText_(row[headerMap[normalizeHeader_(category)]]);
      return value === '1';
    });

    records.push({
      order: order,
      name: name,
      categories: categories
    });
  });

  records.sort(function(a, b) {
    const aNumber = Number(a.order);
    const bNumber = Number(b.order);
    if (Number.isFinite(aNumber) && Number.isFinite(bNumber) && aNumber !== bNumber) return aNumber - bNumber;
    return sortText_(a.order, b.order) || sortText_(a.name, b.name);
  });

  return {
    area: area,
    count: records.length,
    records: records,
    retrievedAt: formatTimestamp_(new Date())
  };
}

function validateWorkbook_() {
  const master = loadMasterRecords_();
  const masterIds = {};
  master.forEach(function(item) { masterIds[item.id] = true; });

  const table = readSheetTable_(getConfig_('DATA_SHEET_NAME'));
  const headerMap = requireHeaders_(table.headers, requiredDataHeaders_(), 'data utama');
  const dataIds = {};
  const validIds = {};
  const seenOrders = {};
  const idsOutsideMaster = {};
  let validRows = 0;
  let ignoredRows = 0;
  let blankNameRows = 0;
  let blankOrderRows = 0;
  let duplicateOrderCount = 0;
  let invalidCategoryValueCount = 0;

  table.rows.forEach(function(row) {
    const id = normalizeAreaId_(row[headerMap[normalizeHeader_(DATA_HEADERS.ID)]]);
    const order = normalizeOrder_(row[headerMap[normalizeHeader_(DATA_HEADERS.ORDER)]]);
    const name = cleanText_(row[headerMap[normalizeHeader_(DATA_HEADERS.NAME)]]);

    if (id) dataIds[id] = true;
    if (id && !masterIds[id]) idsOutsideMaster[id] = true;
    if (!order) blankOrderRows += 1;
    if (!name) blankNameRows += 1;

    CATEGORY_HEADERS.forEach(function(category) {
      const value = cleanText_(row[headerMap[normalizeHeader_(category)]]);
      if (value && value !== '-' && value !== '1') invalidCategoryValueCount += 1;
    });

    if (!id || !order || !name) {
      ignoredRows += 1;
      return;
    }

    validRows += 1;
    validIds[id] = true;
    const orderKey = id + '|' + order;
    if (seenOrders[orderKey]) duplicateOrderCount += 1;
    seenOrders[orderKey] = true;
  });

  const masterWithoutValidData = master
    .filter(function(item) { return !validIds[item.id]; })
    .map(function(item) { return item.id; });

  const idsOutsideMasterList = Object.keys(idsOutsideMaster).sort(sortText_);
  const status = duplicateOrderCount || invalidCategoryValueCount || idsOutsideMasterList.length || masterWithoutValidData.length
    ? 'ATTENTION'
    : 'OK';

  return {
    status: status,
    checkedAt: formatTimestamp_(new Date()),
    sourceRows: table.rows.length,
    validRows: validRows,
    ignoredRows: ignoredRows,
    blankNameRows: blankNameRows,
    blankOrderRows: blankOrderRows,
    masterAreaCount: master.length,
    dataAreaCount: Object.keys(dataIds).length,
    duplicateOrderCount: duplicateOrderCount,
    invalidCategoryValueCount: invalidCategoryValueCount,
    idsOutsideMaster: idsOutsideMasterList,
    masterWithoutValidData: masterWithoutValidData
  };
}

function loadMasterRecords_() {
  const table = readSheetTable_(getConfig_('MASTER_SHEET_NAME'));
  const headerMap = requireHeaders_(table.headers, requiredMasterHeaders_(), 'master area unit');
  const seen = {};
  const result = [];

  table.rows.forEach(function(row) {
    const id = normalizeAreaId_(row[headerMap[normalizeHeader_(MASTER_HEADERS.ID)]]);
    if (!id || seen[id]) return;
    seen[id] = true;
    result.push({
      id: id,
      areaName: cleanText_(row[headerMap[normalizeHeader_(MASTER_HEADERS.AREA_NAME)]]) || id,
      district: cleanText_(row[headerMap[normalizeHeader_(MASTER_HEADERS.DISTRICT)]]) || 'TIDAK DIKETAHUI',
      village: cleanText_(row[headerMap[normalizeHeader_(MASTER_HEADERS.VILLAGE)]]) || 'TIDAK DIKETAHUI'
    });
  });

  if (!result.length) throw appError_('EMPTY_MASTER', 'Master area unit tidak berisi data.');
  return result;
}

function countValidRecordsByArea_() {
  const table = readSheetTable_(getConfig_('DATA_SHEET_NAME'));
  const headerMap = requireHeaders_(table.headers, requiredDataHeaders_(), 'data utama');
  const countMap = {};

  table.rows.forEach(function(row) {
    const id = normalizeAreaId_(row[headerMap[normalizeHeader_(DATA_HEADERS.ID)]]);
    const order = normalizeOrder_(row[headerMap[normalizeHeader_(DATA_HEADERS.ORDER)]]);
    const name = cleanText_(row[headerMap[normalizeHeader_(DATA_HEADERS.NAME)]]);
    if (id && order && name) countMap[id] = (countMap[id] || 0) + 1;
  });
  return countMap;
}

function readSheetTable_(sheetName) {
  const spreadsheetId = getConfig_('SPREADSHEET_ID');
  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  const sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) throw appError_('SHEET_NOT_FOUND', 'Sheet tidak ditemukan: ' + sheetName);

  const values = sheet.getDataRange().getDisplayValues();
  if (!values.length) throw appError_('EMPTY_SHEET', 'Sheet kosong: ' + sheetName);
  return { headers: values[0], rows: values.slice(1) };
}

function requireHeaders_(headers, requiredHeaders, context) {
  const map = {};
  headers.forEach(function(header, index) {
    const key = normalizeHeader_(header);
    if (key && map[key] === undefined) map[key] = index;
  });

  const missing = requiredHeaders.filter(function(header) {
    return map[normalizeHeader_(header)] === undefined;
  });
  if (missing.length) {
    throw appError_('MISSING_HEADERS', 'Header ' + context + ' tidak lengkap: ' + missing.join(', '));
  }
  return map;
}

function requiredDataHeaders_() {
  return [
    DATA_HEADERS.ID,
    DATA_HEADERS.DISTRICT,
    DATA_HEADERS.VILLAGE,
    DATA_HEADERS.AREA_NAME,
    DATA_HEADERS.ORDER,
    DATA_HEADERS.NAME
  ].concat(CATEGORY_HEADERS);
}

function requiredMasterHeaders_() {
  return [MASTER_HEADERS.ID, MASTER_HEADERS.AREA_NAME, MASTER_HEADERS.DISTRICT, MASTER_HEADERS.VILLAGE];
}

function saveValidationReport_(report) {
  PropertiesService.getScriptProperties().setProperties({
    LAST_VALIDATED_AT: report.checkedAt,
    LAST_VALIDATION_REPORT: JSON.stringify(report)
  }, false);
}

function getSavedValidationReport_() {
  const raw = getConfig_('LAST_VALIDATION_REPORT', '');
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (ignore) {
    return null;
  }
}

function buildValidationMessage_(report) {
  return [
    'Status: ' + report.status,
    'area unit master: ' + report.masterAreaCount,
    'Baris sumber: ' + report.sourceRows,
    'Data valid: ' + report.validRows,
    'Baris diabaikan: ' + report.ignoredRows,
    'Duplikasi nomor dalam area unit: ' + report.duplicateOrderCount
  ].join('\n');
}

function clearMetadataCache_() {
  CacheService.getScriptCache().remove('portal-area:metadata:v1');
}

function getConfig_(key, fallback) {
  const value = PropertiesService.getScriptProperties().getProperty(key);
  if (value !== null && value !== '') return value;
  if (Object.prototype.hasOwnProperty.call(APP_DEFAULTS, key)) return APP_DEFAULTS[key];
  if (arguments.length > 1) return fallback;
  throw appError_('CONFIG_MISSING', 'Konfigurasi tidak ditemukan: ' + key);
}

function parseList_(value) {
  return String(value || '')
    .split(',')
    .map(function(item) { return item.trim().toLowerCase(); })
    .filter(function(item, index, array) { return item && array.indexOf(item) === index; });
}

function normalizeEmail_(value) {
  return cleanText_(value).toLowerCase();
}

function normalizeAreaId_(value) {
  return cleanText_(value).replace(/\.0+$/, '').replace(/\s+/g, '');
}

function normalizeOrder_(value) {
  return cleanText_(value).replace(/\.0+$/, '');
}

function cleanText_(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

function normalizeHeader_(value) {
  return cleanText_(value).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function sortText_(a, b) {
  return String(a).localeCompare(String(b), 'id', { numeric: true, sensitivity: 'base' });
}

function formatTimestamp_(date) {
  return Utilities.formatDate(date, APP_DEFAULTS.TIME_ZONE, 'dd MMMM yyyy, HH:mm:ss z');
}

function appError_(code, message) {
  const error = new Error(message);
  error.appCode = code;
  return error;
}

function getPublicErrorMessage_(code) {
  const messages = {
    NOT_INITIALIZED: 'Aplikasi belum dikonfigurasi oleh administrator.',
    IDENTITY_UNAVAILABLE: 'Identitas akun tidak dapat diverifikasi. Hubungi administrator.',
    ACCESS_DENIED: 'Akun Anda tidak mempunyai akses ke aplikasi ini.',
    ADMIN_REQUIRED: 'Fungsi ini hanya tersedia untuk administrator.',
    INVALID_AREA: 'ID area unit yang diminta tidak valid.',
    AREA_NOT_FOUND: 'area unit tidak ditemukan pada data master.',
    SHEET_NOT_FOUND: 'Sumber data belum dikonfigurasi dengan benar.',
    EMPTY_SHEET: 'Sumber data kosong.',
    EMPTY_MASTER: 'Master area unit belum tersedia.',
    MISSING_HEADERS: 'Struktur kolom sumber data tidak sesuai konfigurasi.',
    CONFIG_MISSING: 'Konfigurasi aplikasi belum lengkap.',
    INTERNAL_ERROR: 'Aplikasi mengalami gangguan saat memuat data.'
  };
  return messages[code] || messages.INTERNAL_ERROR;
}
