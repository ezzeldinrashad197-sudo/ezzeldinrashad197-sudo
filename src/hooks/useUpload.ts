import { useState, useRef } from 'react';
import { SubmittalRow } from '../types';
import { processMultiUpload } from '../utils/multiFileParser';
import { format, startOfMonth, endOfMonth } from 'date-fns';
import { logAuditContext } from '../firebase';
import { useLanguage } from '../utils/i18n';

export function useUpload(
  setData: (data: SubmittalRow[]) => void,
  setActiveTab: (tab: 'master_register' | 'monthly' | 'cumulative' | 'delay' | 'rfi' | 'presentation' | 'insights' | 'ncr' | 'sor' | 'ltr') => void,
  setStartDate: (date: string) => void,
  setEndDate: (date: string) => void
) {
  const { t } = useLanguage();
  const [parseMessage, setParseMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const files = input.files;
    if (!files || files.length === 0) return;

    setIsLoading(true);
    try {
       const parsed = await processMultiUpload(files);
       
       if (parsed.length === 0) {
           setParseMessage(t('upload_no_data'));
           setIsError(true);
           await logAuditContext("UPLOAD_FAILED", "log_file", { reason: "No matching data" });
       } else {
           let latestDateStr = '';
           for (let i = 0; i < parsed.length; i++) {
             const subDate = parsed[i].submissionDate;
             if (subDate && subDate > latestDateStr) {
               latestDateStr = subDate;
             }
           }
           if (latestDateStr) {
             const parts = latestDateStr.split('-').map(Number);
             if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
               const localDate = new Date(parts[0], parts[1] - 1, parts[2] || 1);
               setStartDate(format(startOfMonth(localDate), 'yyyy-MM-dd'));
               setEndDate(format(endOfMonth(localDate), 'yyyy-MM-dd'));
             }
           }

           setData(parsed);
           setParseMessage(t('upload_success_params').replace('{count}', String(parsed.length)));
           setIsError(false);
           setActiveTab('master_register');
           await logAuditContext("UPLOAD_SUCCESS", "log_file", { rows: parsed.length, fileNames: Array.from(files).map(f => f.name) });
       }
    } catch (err: any) {
       setParseMessage(t('upload_error'));
       setIsError(true);
       try {
         await logAuditContext("UPLOAD_ERROR", "log_file", { error: err instanceof Error ? err.message : String(err) });
       } catch {
         // Audit logging must not leave the upload UI stuck in a loading state.
       }
    } finally {
       setIsLoading(false);
       input.value = '';
    }
  };

  return {
    parseMessage,
    isError,
    isLoading,
    fileInputRef,
    handleFileUpload,
    setParseMessage,
    setIsError
  };
}
