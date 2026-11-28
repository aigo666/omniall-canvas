export const RECREATE_PROJECT_STORE = "recreate_projects";
export const RECREATE_MAX_VIDEO_BYTES = 500 * 1024 * 1024;
export const RECREATE_MAX_VIDEO_SECONDS = 5 * 60;
export const RECREATE_MAX_CHARACTERS = 8;

export type RecreateStep = "analyze" | "materials" | "videos";
export type RecreateSegmentStatus = "idle" | "generating" | "success" | "failed";
export type RecreateAnalysisStatus = "idle" | "running" | "done" | "failed";

export type RecreateCharacter = {
    id: string;
    name: string;
    imageUrl: string;
    storageKey?: string;
};

export type RecreateSegment = {
    id: string;
    index: number;
    startSec: number;
    endSec: number;
    title: string;
    prompt: string;
    dialogue?: string;
    camera?: string;
    previewUrl?: string;
    characterIds: string[];
    status: RecreateSegmentStatus;
    resultUrl?: string;
    error?: string;
};

export type RecreateProject = {
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    step: RecreateStep;
    sourceVideoUrl: string;
    sourceFileName?: string;
    durationSec: number;
    width: number;
    height: number;
    maxSegmentSec: 15 | 30;
    userPrompt: string;
    characters: RecreateCharacter[];
    segments: RecreateSegment[];
    analysisStatus: RecreateAnalysisStatus;
    analysisError?: string;
};

export function formatClock(sec: number) {
    const total = Math.max(0, Math.round(sec));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function readVideoFileMeta(file: File): Promise<{ durationSec: number; width: number; height: number; previewUrl: string }> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const video = document.createElement("video");
        video.preload = "metadata";
        video.muted = true;
        video.playsInline = true;
        video.onloadedmetadata = () => {
            const durationSec = Number.isFinite(video.duration) ? video.duration : 0;
            const width = video.videoWidth || 0;
            const height = video.videoHeight || 0;
            video.currentTime = Math.min(0.2, Math.max(0, durationSec / 10));
        };
        video.onseeked = () => {
            try {
                const canvas = document.createElement("canvas");
                canvas.width = video.videoWidth || 640;
                canvas.height = video.videoHeight || 360;
                const ctx = canvas.getContext("2d");
                if (!ctx) throw new Error("无法截取视频预览");
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const previewUrl = canvas.toDataURL("image/jpeg", 0.82);
                resolve({ durationSec: Number.isFinite(video.duration) ? video.duration : 0, width: video.videoWidth || 0, height: video.videoHeight || 0, previewUrl });
            } catch (error) {
                reject(error instanceof Error ? error : new Error("无法读取视频信息"));
            } finally {
                URL.revokeObjectURL(url);
            }
        };
        video.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error("无法读取视频信息"));
        };
        video.src = url;
    });
}

export async function sampleVideoFrames(file: File, timestamps: number[]): Promise<string[]> {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.src = url;
    await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error("无法加载视频帧"));
    });

    const frames: string[] = [];
    try {
        for (const stamp of timestamps) {
            await new Promise<void>((resolve, reject) => {
                const onSeeked = () => {
                    video.removeEventListener("seeked", onSeeked);
                    try {
                        const canvas = document.createElement("canvas");
                        const maxW = 768;
                        const scale = Math.min(1, maxW / (video.videoWidth || maxW));
                        canvas.width = Math.max(1, Math.round((video.videoWidth || maxW) * scale));
                        canvas.height = Math.max(1, Math.round((video.videoHeight || 432) * scale));
                        const ctx = canvas.getContext("2d");
                        if (!ctx) throw new Error("无法截取视频帧");
                        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                        frames.push(canvas.toDataURL("image/jpeg", 0.78));
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                };
                video.addEventListener("seeked", onSeeked);
                video.currentTime = Math.min(Math.max(0, stamp), Math.max(0, video.duration - 0.05));
            });
        }
    } finally {
        URL.revokeObjectURL(url);
    }
    return frames;
}

export function buildSegmentWindows(durationSec: number, maxSegmentSec: 15 | 30) {
    const safeDuration = Math.max(1, durationSec || 1);
    const windows: { startSec: number; endSec: number }[] = [];
    let cursor = 0;
    while (cursor < safeDuration - 0.05) {
        const endSec = Math.min(safeDuration, cursor + maxSegmentSec);
        windows.push({ startSec: cursor, endSec });
        cursor = endSec;
    }
    return windows.length ? windows : [{ startSec: 0, endSec: safeDuration }];
}

export function parseAnalysisJson(raw: string): Array<{ title?: string; prompt?: string; dialogue?: string; camera?: string }> {
    const trimmed = raw.trim();
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const text = fenced?.[1]?.trim() || trimmed;
    const start = text.indexOf("[");
    const end = text.lastIndexOf("]");
    if (start < 0 || end <= start) return [];
    try {
        const parsed = JSON.parse(text.slice(start, end + 1));
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}
