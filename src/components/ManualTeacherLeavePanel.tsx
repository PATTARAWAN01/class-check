"use client";

import React, { useState, useMemo } from "react";
import type {
  AcademicTerm,
  SubstituteAssignment,
  SubstituteLeaveType,
  Teacher,
  TimetableEntry,
} from "@/types";
import { saveSubstituteAssignment } from "@/lib/storage";
import { getThaiDateString, formatThaiDateShort } from "@/lib/dateUtils";
import { getDayOfWeekThai } from "@/lib/missingCheckinUtils";
import { UserX, Calendar, CheckSquare, Square, Send, AlertCircle } from "lucide-react";

interface ManualTeacherLeavePanelProps {
  teachers: Teacher[];
  timetable: TimetableEntry[];
  activeTerm: AcademicTerm | null;
  onSuccess: () => Promise<void>;
  showNotice: (msg: string, type?: "success" | "error") => void;
}

interface TeacherPeriodSlot {
  key: string;
  period: number;
  classroomId: string;
  gradeRoom: string;
  subjectCode: string;
  subjectName: string;
}

const LEAVE_LABELS: Record<SubstituteLeaveType, string> = {
  sick: "ลาป่วย",
  personal: "ลากิจ",
  official: "ไปราชการ",
};

const DAY_NAMES = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];

export default function ManualTeacherLeavePanel({
  teachers,
  timetable,
  activeTerm,
  onSuccess,
  showNotice,
}: ManualTeacherLeavePanelProps) {
  const [date, setDate] = useState(() => getThaiDateString());
  const [teacherId, setTeacherId] = useState("");
  const [leaveType, setLeaveType] = useState<SubstituteLeaveType>("sick");
  const [selectedSlotKeys, setSelectedSlotKeys] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  const sortedTeachers = useMemo(
    () => [...teachers].sort((a, b) => a.fullName.localeCompare(b.fullName, "th")),
    [teachers]
  );

  const selectedTeacher = useMemo(
    () => teachers.find((t) => t.id === teacherId) || null,
    [teachers, teacherId]
  );

  const dayOfWeek = useMemo(() => getDayOfWeekThai(date), [date]);

  // Expand all periods this teacher teaches on the chosen weekday
  const teacherSlots = useMemo<TeacherPeriodSlot[]>(() => {
    if (!selectedTeacher || dayOfWeek < 1 || dayOfWeek > 5) return [];
    const norm = (s: string) =>
      (s || "")
        .replace(/^(นาย|นางสาว|นาง|ว่าที่ร้อยตรี|ดร\.|อ\.|ครู)\s*/, "")
        .replace(/\s+/g, "")
        .trim();
    const targetBare = norm(selectedTeacher.fullName);

    const matched = timetable.filter((tt) => {
      if (tt.dayOfWeek !== dayOfWeek) return false;
      if (tt.teacherId === selectedTeacher.id) return true;
      const ttBare = norm(tt.teacherName);
      return Boolean(targetBare && ttBare && (ttBare === targetBare || ttBare.includes(targetBare)));
    });

    const slots: TeacherPeriodSlot[] = [];
    const seen = new Set<string>();
    for (const tt of matched) {
      const pStart = tt.periodStart || 1;
      const pEnd = Math.max(pStart, tt.periodEnd || pStart);
      for (let p = pStart; p <= pEnd; p++) {
        const key = `${tt.classroomId}_p${p}`;
        if (seen.has(key)) continue;
        seen.add(key);
        slots.push({
          key,
          period: p,
          classroomId: tt.classroomId,
          gradeRoom: tt.gradeRoom,
          subjectCode: tt.subjectCode,
          subjectName: tt.subjectName,
        });
      }
    }
    return slots.sort((a, b) => a.period - b.period);
  }, [selectedTeacher, timetable, dayOfWeek]);

  // Auto-select all slots whenever teacher or date changes
  const handleSelectTeacherOrDate = (newTeacherId: string, newDate: string) => {
    setTeacherId(newTeacherId);
    setDate(newDate);
    const tch = teachers.find((t) => t.id === newTeacherId);
    const dow = getDayOfWeekThai(newDate);
    if (!tch || dow < 1 || dow > 5) {
      setSelectedSlotKeys(new Set());
      return;
    }
    const norm = (s: string) =>
      (s || "")
        .replace(/^(นาย|นางสาว|นาง|ว่าที่ร้อยตรี|ดร\.|อ\.|ครู)\s*/, "")
        .replace(/\s+/g, "")
        .trim();
    const targetBare = norm(tch.fullName);
    const nextKeys = new Set<string>();
    for (const tt of timetable) {
      if (tt.dayOfWeek !== dow) continue;
      if (tt.teacherId !== tch.id && norm(tt.teacherName) !== targetBare) continue;
      const pStart = tt.periodStart || 1;
      const pEnd = Math.max(pStart, tt.periodEnd || pStart);
      for (let p = pStart; p <= pEnd; p++) {
        nextKeys.add(`${tt.classroomId}_p${p}`);
      }
    }
    setSelectedSlotKeys(nextKeys);
  };

  const toggleSlot = (key: string) => {
    setSelectedSlotKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTeacher) {
      showNotice("กรุณาเลือกครูประจำวิชาที่ลา", "error");
      return;
    }
    const chosen = teacherSlots.filter((s) => selectedSlotKeys.has(s.key));
    if (chosen.length === 0) {
      showNotice("กรุณาเลือกอย่างน้อย 1 คาบที่ไม่มีครูสอนแทน", "error");
      return;
    }

    setSaving(true);
    try {
      const termId = activeTerm?.id || "term_2_2569";
      const origFullName = `${selectedTeacher.prefix}${selectedTeacher.fullName}`;
      const nowIso = new Date().toISOString();

      for (const slot of chosen) {
        const safeRoom = slot.classroomId.replace(/[^a-zA-Z0-9_-]/g, "_");
        const sub: SubstituteAssignment = {
          id: `sub_leave_${date}_${safeRoom}_p${slot.period}`,
          termId,
          date,
          dayOfWeek,
          department: selectedTeacher.department || "ทั่วไป",
          originalTeacherId: selectedTeacher.id,
          originalTeacherName: origFullName,
          leaveType,
          periodStart: slot.period,
          periodEnd: slot.period,
          classroomId: slot.classroomId,
          gradeRoom: slot.gradeRoom,
          subjectCode: slot.subjectCode,
          subjectName: slot.subjectName,
          substituteTeacherId: "",
          substituteTeacherName: "",
          substituteDepartment: "",
          note: "ยังไม่มีผู้สอนแทน",
          recordedByDept: "ผู้ดูแลระบบ (บันทึกครูลา-ไม่มีสอนแทน)",
          createdAt: nowIso,
        };
        // saveSubstituteAssignment automatically creates the locked att_leave_... AttendanceRecord!
        await saveSubstituteAssignment(sub);
      }

      await onSuccess();
      showNotice(
        `บันทึกครูลา (ไม่มีสอนแทน) ของ ${origFullName} วันที่ ${formatThaiDateShort(date)} จำนวน ${chosen.length} คาบเรียบร้อยแล้ว (ล็อกหน้าเช็คชื่อนักเรียนและลงประวัติลาอัตโนมัติ)`
      );
      setTeacherId("");
      setSelectedSlotKeys(new Set());
    } catch (err: any) {
      console.error(err);
      showNotice("เกิดข้อผิดพลาดในการบันทึก: " + (err.message || ""), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-rose-200/90 p-5 shadow-sm space-y-4">
      <div className="flex items-start gap-3 border-b border-slate-100 pb-3">
        <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
          <UserX className="w-5 h-5" />
        </div>
        <div>
          <h3 className="text-sm sm:text-base font-bold text-slate-800">
            บันทึกครูลาที่ไม่มีครูสอนแทน (ล็อกหน้าเช็คชื่อนักเรียน + ลงสถานะลาอัตโนมัติ)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            ใช้เมื่อทางโรงเรียนไม่สามารถจัดครูเข้าสอนแทนได้ — ระบบจะแสดงชื่อครูประจำวิชา ล็อกไม่ให้นักเรียนเช็ค และลงสถานะไม่เข้าสอน (ลาป่วย/ลากิจ/ไปราชการ) ให้อัตโนมัติ
          </p>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-3">
            <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              วันที่ครูลา *
            </label>
            <input
              type="date"
              value={date}
              onChange={(e) => handleSelectTeacherOrDate(teacherId, e.target.value)}
              required
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-rose-500"
            />
          </div>

          <div className="sm:col-span-5">
            <label className="block font-bold text-slate-700 mb-1">
              เลือกครูประจำวิชาที่ลา *
            </label>
            <select
              value={teacherId}
              onChange={(e) => handleSelectTeacherOrDate(e.target.value, date)}
              required
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-rose-500"
            >
              <option value="">-- เลือกรายชื่อครู --</option>
              {sortedTeachers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.prefix}
                  {t.fullName} ({t.department.replace("กลุ่มสาระการเรียนรู้", "")})
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-4">
            <label className="block font-bold text-slate-700 mb-1">ประเภทการลา *</label>
            <div className="grid grid-cols-3 gap-1.5">
              {(["sick", "personal", "official"] as SubstituteLeaveType[]).map((lt) => (
                <button
                  key={lt}
                  type="button"
                  onClick={() => setLeaveType(lt)}
                  className={`py-2 px-2 rounded-xl font-bold border transition-all ${
                    leaveType === lt
                      ? "bg-rose-600 text-white border-rose-600 shadow-xs"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-rose-50"
                  }`}
                >
                  {LEAVE_LABELS[lt]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Auto-detected periods for selected teacher on that day */}
        {selectedTeacher && (
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-800">
                ตารางสอนวัน{DAY_NAMES[dayOfWeek]} ({formatThaiDateShort(date)}) ของ{" "}
                <span className="text-rose-700">
                  {selectedTeacher.prefix}
                  {selectedTeacher.fullName}
                </span>{" "}
                — พบ {teacherSlots.length} คาบ:
              </span>
              {teacherSlots.length > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedSlotKeys(new Set(teacherSlots.map((s) => s.key)))}
                    className="text-[11px] font-semibold text-sky-700 hover:underline"
                  >
                    เลือกทั้งหมด
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedSlotKeys(new Set())}
                    className="text-[11px] font-semibold text-slate-500 hover:underline"
                  >
                    ล้างการเลือก
                  </button>
                </div>
              )}
            </div>

            {dayOfWeek === 0 || dayOfWeek === 6 ? (
              <div className="text-amber-700 flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4" />
                <span>วันที่เลือกเป็นวันเสาร์–อาทิตย์ ไม่มีตารางสอน</span>
              </div>
            ) : teacherSlots.length === 0 ? (
              <div className="text-slate-500 flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4" />
                <span>ไม่พบคาบสอนของครูท่านนี้ในวัน{DAY_NAMES[dayOfWeek]}</span>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {teacherSlots.map((slot) => {
                  const checked = selectedSlotKeys.has(slot.key);
                  return (
                    <button
                      key={slot.key}
                      type="button"
                      onClick={() => toggleSlot(slot.key)}
                      className={`p-2.5 rounded-xl border text-left flex items-start gap-2 transition-all ${
                        checked
                          ? "bg-rose-50 border-rose-300 text-rose-950 shadow-xs"
                          : "bg-white border-slate-200 text-slate-500 hover:bg-slate-100/70"
                      }`}
                    >
                      {checked ? (
                        <CheckSquare className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      ) : (
                        <Square className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="font-bold">
                          คาบ {slot.period} • ห้อง {slot.gradeRoom}
                        </div>
                        <div className="text-[11px] truncate opacity-85">
                          {slot.subjectCode} {slot.subjectName}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || !selectedTeacher || selectedSlotKeys.size === 0}
            className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold shadow-sm flex items-center gap-1.5 disabled:opacity-40"
          >
            <Send className="w-3.5 h-3.5" />
            <span>
              {saving
                ? "กำลังบันทึก..."
                : `บันทึกครูลา ไม่มีสอนแทน (${selectedSlotKeys.size} คาบ)`}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
