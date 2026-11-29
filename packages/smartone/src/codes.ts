/** Code tables copied from SmartOne Cashbox Fiscal API v4.1 (PDF §2.3, §2.4, p. iii, §3.1). */

export const SMARTONE_TAX_CODES = {
  '4': 'ƏDV 18%',
  '6': 'ƏDV-dən Azad',
  '1': 'Sadə Vergi 2%',
  '3': 'Sadə Vergi 8%',
  '7': 'Ticarət əlavəsi 18%', // requires itemMarginSum
} as const;
export type SmartOneTaxCode = keyof typeof SMARTONE_TAX_CODES;

export const SMARTONE_UNIT_CODES = {
  '0': 'ədəd',
  '1': 'kq',
  '2': 'litr',
  '3': 'm',
  '4': 'm²',
  '5': 'm³',
} as const;
export type SmartOneUnitCode = keyof typeof SMARTONE_UNIT_CODES;

export const SMARTONE_PAYMENT_CODES = {
  B: 'bonus',
  V: 'kart',
  C: 'nağd',
  D: 'nisyə',
  N: 'nağdsız',
} as const;
export type SmartOnePaymentCode = keyof typeof SMARTONE_PAYMENT_CODES;

/** /sale error codes (also used by /refund; subsets apply to other endpoints). */
export const SMARTONE_ERROR_CODES: Readonly<Record<number, string>> = {
  0: 'Xəta yoxdur',
  1: 'Avtorizasiya səhvi',
  2: 'JSON formatı səhv',
  3: 'Məcburi parametrlər daxil edilməyib',
  4: 'Sənədin ümumi məbləği mövqelərdəki məbləğə uyğun deyil',
  5: 'Daxili səhv',
  6: 'Növbə açılmayıb',
  7: 'Ödəniş növü dəstəklənmir',
  8: 'Sənəd tam ödənilməyib',
  9: 'Sənəd tapılmadı',
  10: 'Sənəd fiskalizasiya olunmayıb',
  11: 'Nağd ödənişdə yalnız nağd geri qaytarılma mümkündür',
  12: 'Vergi faiz dərəcəsi uyğun deyil',
  13: 'Kreditin ödənilməsi yalnız bir ödəniş növü ilə qəbul edilir',
  16: 'Vergilər üçün yanlış faiz',
  18: 'Geri qaytarılan məhsul satış çekində tapılmadı',
  19: 'Geri qaytarılan məhsulun miqdarı həddindən çoxdur',
  20: 'Əvvəlcədən ödəniş sənədinin nömrəsi göstərilməyib',
  21: 'Əvvəlcədən ödəniş çeki tapılmadı',
  22: 'Növbə müəyyən edilmiş saat limitini keçib',
  23: 'Kartla ödəniş üçün bank terminalı qoşulmayıb',
  25: 'Ödəniş üçün xüsusi tətbiq qoşulmayıb',
};

export const SMARTONE_ENDPOINTS = [
  '/sale', '/refund', '/rollback', '/prepay', '/creditpay', '/x_report', '/open_shift', '/close_shift',
  '/check_shift', '/deposit', '/withdraw', '/get_info', '/dates_report', '/check_copy', '/reprint',
  '/correct_period', '/rollback_correction', '/control_tape', '/audit',
] as const;
export type SmartOneEndpoint = (typeof SMARTONE_ENDPOINTS)[number];
