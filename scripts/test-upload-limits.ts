import { strict as assert } from 'node:assert';
import { UPLOAD_LIMITS, addActualZipExpandedBytes, validateUploadSelection, validateZipEntries } from '../src/utils/uploadLimits';
const throws = (fn: () => unknown, pattern: RegExp) => assert.throws(fn, pattern);
validateUploadSelection([{ name: 'register.xlsx', size: 1024 }]);
throws(() => validateUploadSelection(Array.from({length: UPLOAD_LIMITS.maxSelectedFiles + 1}, (_, i) => ({name: `f${i}.xlsx`, size: 1}))), /Too many files/);
throws(() => validateUploadSelection([{name:'large.xlsx', size:UPLOAD_LIMITS.maxFileBytes + 1}]), /50 MB/);
throws(() => validateUploadSelection([{name:'a.xlsx',size:40*1024*1024},{name:'b.xlsx',size:40*1024*1024},{name:'c.xlsx',size:30*1024*1024}]), /combined limit/);
assert.equal(validateZipEntries([{name:'folder/register.xlsx',isDirectory:false,compressedBytes:1000,uncompressedBytes:5000},{name:'readme.txt',isDirectory:false,compressedBytes:10,uncompressedBytes:20}]).length,1);
throws(() => validateZipEntries([{name:'../escape.xlsx',isDirectory:false,compressedBytes:100,uncompressedBytes:100}]), /Unsafe ZIP/);
throws(() => validateZipEntries([{name:'bomb.xlsx',isDirectory:false,compressedBytes:100,uncompressedBytes:20*1024*1024}]), /compression ratio/);
throws(() => validateZipEntries(Array.from({length:UPLOAD_LIMITS.maxZipEntries+1},(_,i)=>({name:`f${i}.txt`,isDirectory:false,compressedBytes:1,uncompressedBytes:1}))), /too many entries/);
console.log('UPLOAD_LIMITS_REGRESSION_PASS');

throws(() => validateZipEntries([
  {name:'Registers/Drawings.xlsx',isDirectory:false,compressedBytes:1000,uncompressedBytes:2000},
  {name:'registers/drawings.xlsx',isDirectory:false,compressedBytes:1000,uncompressedBytes:2000},
]), /Duplicate normalized ZIP workbook path/);
throws(() => validateZipEntries([{name:'./register.xlsx',isDirectory:false,compressedBytes:1000,uncompressedBytes:2000}]), /Unsafe ZIP entry path/);
const nearAggregateLimit = UPLOAD_LIMITS.maxZipExpandedBytes - 1024;
assert.equal(addActualZipExpandedBytes(nearAggregateLimit, 1024), UPLOAD_LIMITS.maxZipExpandedBytes);
throws(() => addActualZipExpandedBytes(nearAggregateLimit, 1025), /combined expanded workbook size limit/);
throws(() => addActualZipExpandedBytes(0, UPLOAD_LIMITS.maxZipEntryBytes + 1), /expanded size limit/);
console.log('ZIP_ACTUAL_EXPANSION_AND_PATH_COLLISION_REGRESSION_PASS');

throws(() => validateZipEntries([{name:'C:/outside/register.xlsx',isDirectory:false,compressedBytes:100,uncompressedBytes:100}]), /Unsafe ZIP/);
throws(() => validateZipEntries([{name:'folder\\\\..\\\\outside.xlsx',isDirectory:false,compressedBytes:100,uncompressedBytes:100}]), /Unsafe ZIP/);
throws(() => validateZipEntries([{name:'bad' + String.fromCharCode(0) + 'name.xlsx',isDirectory:false,compressedBytes:100,uncompressedBytes:100}]), /Unsafe ZIP/);
console.log('ZIP_WINDOWS_TRAVERSAL_AND_NUL_PATH_REGRESSION_PASS');
