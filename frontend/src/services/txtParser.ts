/**
 * TXT 檔案解析服務
 * 
 * 用途：將固定寬度格式的出勤刷卡記錄 TXT 檔案內容解析為 AttendanceRecord[]
 * 流程：
 * 1. 讀取 TXT 檔案內容
 * 2. 尋找標題列（員工姓名、歸屬日期）
 * 3. 逐行解析員工記錄區塊
 * 4. 提取員工編號、姓名、日期、考勤別、刷卡時間
 * 5. 驗證格式並回傳 AttendanceRecord 陣列
 * 
 * 支援格式：
 * - 固定寬度格式的文字檔
 * - 包含員工編號、姓名、歸屬日期、考勤別、刷卡時間等欄位
 * - 民國年日期格式（例如：1141001）
 */

import { KNOWN_LEAVE_TYPE_PATTERN } from '../constants/leaveTypes';
import type { AttendanceRecord } from '../types';

/** 出勤檔「n時」換算成天：8 小時＝1 日。 */
const HOURS_PER_LEAVE_DAY = 8;

/** `假別/n日` 或 `假別(小時)/n時`。 */
const LEAVE_QUANTITY_UNIT = String.raw`(?:\(小時\))?\/(\d+(?:\.\d+)?)(日|時)`;

const KNOWN_LEAVE_REGEX = new RegExp(
  `(${KNOWN_LEAVE_TYPE_PATTERN})${LEAVE_QUANTITY_UNIT}`,
);
const UNKNOWN_LEAVE_REGEX = new RegExp(
  String.raw`([\u4e00-\u9fa5]{1,10})${LEAVE_QUANTITY_UNIT}`,
);

function leaveQuantityInDays(amountRaw: string, unit: string): number {
  const amount = Number.parseFloat(amountRaw);
  if (!Number.isFinite(amount)) return 0;
  if (unit === '時') return amount / HOURS_PER_LEAVE_DAY;
  return amount;
}

function readLeaveFromLine(
  line: string,
): { attendanceType: string; leaveQuantity: number } | null {
  const known = line.match(KNOWN_LEAVE_REGEX);
  if (known?.[1]) {
    return {
      attendanceType: known[1],
      leaveQuantity: leaveQuantityInDays(known[2] ?? '0', known[3] ?? '日'),
    };
  }
  const unknown = line.match(UNKNOWN_LEAVE_REGEX);
  const unknownName = unknown?.[1];
  if (unknownName && !['上班', '下班'].includes(unknownName)) {
    return {
      attendanceType: unknownName,
      leaveQuantity: leaveQuantityInDays(unknown[2] ?? '0', unknown[3] ?? '日'),
    };
  }
  return null;
}

/**
 * 解析後的記錄介面（內部使用）
 */
interface ParsedRecord {
  /** 員工編號 */
  employeeId: string;
  /** 員工姓名 */
  name: string;
  /** 歸屬日期（民國年格式） */
  date: string;
  /** 考勤別（§7.6 清單、未知假別如颱風假、或空白） */
  attendanceType: string;
  /** 請假數量（天數） */
  leaveQuantity: number;
  /** 上班打卡時間（格式：HH:mm） */
  clockIn: string;
  /** 下班打卡時間（格式：HH:mm） */
  clockOut: string;
}

/**
 * 解析 TXT 檔案的單一記錄區塊
 * @param {string[]} lines - 記錄區塊的行陣列
 * @returns {ParsedRecord | null} 解析後的記錄物件，若解析失敗則返回 null
 */
function parseRecord(lines: string[]): ParsedRecord | null {
  if (lines.length === 0) return null;

  const result: ParsedRecord = {
    employeeId: '',
    name: '',
    date: '',
    attendanceType: '',
    leaveQuantity: 0,
    clockIn: '',
    clockOut: ''
  };

  // 解析第一行：員工姓名和歸屬日期
  const firstLine = lines[0];
  
  // 提取員工編號和姓名（格式：100057 鄒東良）
  const nameMatch = firstLine.match(/(\d{6})\s+([\u4e00-\u9fa5]+)/);
  if (nameMatch) {
    result.employeeId = nameMatch[1];
    result.name = nameMatch[2];
  }

  // 提取歸屬日期（格式：1141101 或 1141104/1）
  const dateMatch = firstLine.match(/(\d{7})(?:\/\d)?/);
  if (dateMatch) {
    result.date = dateMatch[1];
  }

  // 提取考勤別和數量（假別/n日，或假別(小時)/n時；時數除以 8 為日）
  const leave = readLeaveFromLine(firstLine);
  if (leave) {
    result.attendanceType = leave.attendanceType;
    result.leaveQuantity = leave.leaveQuantity;
  }

  // 提取刷卡時間
  let clockIn = '';
  let clockOut = '';
  const fallbackTimes: string[] = [];
  
  for (const line of lines) {
    // 匹配刷卡時間（格式：1141104 08:38 或在行尾）
    // 格式1: "1141104 08:38    正常/異常/符合"
    const timeMatch = line.match(/\d{7}\s+(\d{2}:\d{2})\s+(?:正常|異常|符合)/);
    if (timeMatch) {
      if (line.includes('上班/')) {
        clockIn = timeMatch[1];
      } else if (line.includes('下班/')) {
        clockOut = timeMatch[1];
      } else {
        fallbackTimes.push(timeMatch[1]);
      }
    }
  }

  // 處理未明確標示上班/下班的情境
  if (fallbackTimes.length > 0) {
    if (fallbackTimes.length === 1 && !clockIn && !clockOut) {
      // 只有一筆未標示的打卡，且上下班都為空時，依據時段判斷 (大於等於 12:00 視為下班)
      const hour = parseInt(fallbackTimes[0].split(':')[0], 10);
      if (hour >= 12) {
        clockOut = fallbackTimes.shift() || '';
      } else {
        clockIn = fallbackTimes.shift() || '';
      }
    } else {
      // 若有兩筆以上，或已存在一筆明確打卡，則依序補齊空缺
      if (!clockIn && fallbackTimes.length > 0) {
        clockIn = fallbackTimes.shift() || '';
      }
      if (!clockOut && fallbackTimes.length > 0) {
        clockOut = fallbackTimes.shift() || '';
      }
    }
  }

  result.clockIn = clockIn;
  result.clockOut = clockOut;

  return result;
}

/**
 * 將 TXT 檔案內容解析為 AttendanceRecord 陣列
 * @param {string} content - TXT 檔案內容（字串）
 * @returns {AttendanceRecord[]} 出勤記錄陣列
 * @throws {Error} 若格式錯誤則拋出錯誤
 */
export function parseTxtContent(content: string): AttendanceRecord[] {
  // 格式驗證：檢查內容是否為空
  if (!content || content.trim() === '') {
    throw new Error('TXT 檔案內容為空，請確認檔案格式是否正確。');
  }

  const lines = content.split('\n');
  const records: AttendanceRecord[] = [];
  let currentRecord: string[] = [];
  let isDataSection = false;
  let hasHeaderRow = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 判斷是否開始資料區段（跳過標題）
    if (line.includes('員工姓名') && line.includes('歸屬日期')) {
      isDataSection = true;
      hasHeaderRow = true;
      continue;
    }

    // 跳過分隔線和空白行
    if (line.includes('====') || line.includes('... 接下頁 ...') || line.trim() === '') {
      if (currentRecord.length > 0) {
        const parsed = parseRecord(currentRecord);
        if (parsed && parsed.employeeId) {
          records.push({
            employeeId: parsed.employeeId,
            name: parsed.name,
            date: parsed.date,
            attendanceType: parsed.attendanceType || '',
            leaveQuantity: parsed.leaveQuantity || 0,
            clockIn: parsed.clockIn,
            clockOut: parsed.clockOut,
          });
        }
        currentRecord = [];
      }
      continue;
    }

    // 收集記錄行（檢查是否包含員工編號模式）
    if (isDataSection && /\d{6}\s+[\u4e00-\u9fa5]+/.test(line)) {
      // 新記錄開始
      if (currentRecord.length > 0) {
        const parsed = parseRecord(currentRecord);
        if (parsed && parsed.employeeId) {
          records.push({
            employeeId: parsed.employeeId,
            name: parsed.name,
            date: parsed.date,
            attendanceType: parsed.attendanceType || '',
            leaveQuantity: parsed.leaveQuantity || 0,
            clockIn: parsed.clockIn,
            clockOut: parsed.clockOut,
          });
        }
      }
      currentRecord = [line];
    } else if (currentRecord.length > 0 && line.includes('---------')) {
      // 記錄結束
      const parsed = parseRecord(currentRecord);
      if (parsed && parsed.employeeId) {
        records.push({
          employeeId: parsed.employeeId,
          name: parsed.name,
          date: parsed.date,
          attendanceType: parsed.attendanceType || '',
          leaveQuantity: parsed.leaveQuantity || 0,
          clockIn: parsed.clockIn,
          clockOut: parsed.clockOut,
        });
      }
      currentRecord = [];
    } else if (currentRecord.length > 0) {
      // 繼續收集同一記錄的行
      currentRecord.push(line);
    }
  }

  // 處理最後一筆記錄
  if (currentRecord.length > 0) {
    const parsed = parseRecord(currentRecord);
    if (parsed && parsed.employeeId) {
      records.push({
        employeeId: parsed.employeeId,
        name: parsed.name,
        date: parsed.date,
        attendanceType: parsed.attendanceType || '',
        leaveQuantity: parsed.leaveQuantity || 0,
        clockIn: parsed.clockIn,
        clockOut: parsed.clockOut,
      });
    }
  }

  // 格式驗證：檢查是否找到標題行
  if (!hasHeaderRow) {
    throw new Error('TXT 檔案格式錯誤：找不到必要的標題行（員工姓名、歸屬日期）。請確認這是正確的出勤刷卡記錄檔案。');
  }

  // 格式驗證：檢查是否至少有一筆記錄
  if (records.length === 0) {
    throw new Error('TXT 檔案中沒有找到有效的出勤記錄。請確認檔案內容是否正確。');
  }

  return records;
}

/**
 * 從 File 物件讀取並解析 TXT 內容
 * @param {File} file - File 物件
 * @returns {Promise<AttendanceRecord[]>} 出勤記錄陣列的 Promise
 * @throws {Error} 若讀取或解析失敗則 reject
 */
export function parseTxtFile(file: File): Promise<AttendanceRecord[]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    
    reader.onload = (event) => {
      try {
        const content = event.target?.result as string;
        const records = parseTxtContent(content);
        resolve(records);
      } catch (error) {
        reject(error);
      }
    };
    
    reader.onerror = () => {
      reject(new Error('讀取 TXT 檔案失敗'));
    };
    
    reader.readAsText(file, 'utf-8');
  });
}

