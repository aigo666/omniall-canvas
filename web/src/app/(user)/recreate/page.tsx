"use client";

import { App, Empty, Input, Modal } from "antd";
import localforage from "localforage";
import {
    Clapperboard,
    Film,
    FolderOpen,
    ImagePlus,
    Images,
    LoaderCircle,
    Play,
    Plus,
    Sparkles,
    Trash2,
    Upload,
    Users,
    VideoIcon,
    WandSparkles,
} from "lucide-react";
import { nanoid } from "nanoid";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from "react";

import { AssetPickerModal, type AssetPickerTab, type InsertAssetPayload } from "@/app/(user)/canvas/components/asset-picker-modal";
import {
    RECREATE_MAX_CHARACTERS,
    RECREATE_MAX_VIDEO_BYTES,
    RECREATE_MAX_VIDEO_SECONDS,
    RECREATE_PROJECT_STORE,
    buildSegmentWindows,
    formatClock,
    parseAnalysisJson,
    readVideoFileMeta,
    sampleVideoFrames,
    type RecreateCharacter,
    type RecreateProject,
    type RecreateSegment,
    type RecreateStep,
} from "@/app/(user)/recreate/lib";
import { t, useLocale } from "@/i18n";
import { cn } from "@/lib/utils";
import { analyzeRecreateStoryboard } from "@/services/api/recreate";
import { requestVideoGeneration } from "@/services/api/video";
import { uploadAssetMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";

const projectStore = localforage.createInstance({ name: "infinite-canvas", storeName: RECREATE_PROJECT_STORE });

const DEFAULT_PROMPT = "把镜头里的人物替换成我上传的形象，保持原片的场景构图、字幕风格和节奏。";

export default function RecreateStudioPage() {
    const locale = useLocale();
    const { message } = App.useApp();
    const config = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    const videoInputRef = useRef<HTMLInputElement>(null);
    const characterInputRef = useRef<HTMLInputElement>(null);
    const pendingSourceFileRef = useRef<File | null>(null);

    const [projects, setProjects] = useState<RecreateProject[]>([]);
    const [activeId, setActiveId] = useState<string | null>(null);
    const [sourceFile, setSourceFile] = useState<File | null>(null);
    const [sourcePreview, setSourcePreview] = useState("");
    const [sourceMeta, setSourceMeta] = useState<{ durationSec: number; width: number; height: number } | null>(null);
    const [characters, setCharacters] = useState<RecreateCharacter[]>([]);
    const [maxSegmentSec, setMaxSegmentSec] = useState<15 | 30>(15);
    const [userPrompt, setUserPrompt] = useState(DEFAULT_PROMPT);
    const [dragging, setDragging] = useState(false);
    const [starting, setStarting] = useState(false);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [assetPickerTab, setAssetPickerTab] = useState<AssetPickerTab>("my-assets");
    const [assetPickerMode, setAssetPickerMode] = useState<"video" | "character">("video");
    const projectsRef = useRef<RecreateProject[]>([]);
    const activeIdRef = useRef<string | null>(null);

    const activeProject = useMemo(() => projects.find((item) => item.id === activeId) || null, [projects, activeId]);

    useEffect(() => {
        projectsRef.current = projects;
    }, [projects]);

    useEffect(() => {
        activeIdRef.current = activeId;
    }, [activeId]);

    useEffect(() => {
        void projectStore.getItem<RecreateProject[]>("list").then((list) => {
            if (Array.isArray(list)) setProjects(list.sort((a, b) => b.updatedAt - a.updatedAt));
        });
    }, []);

    const persistProjects = useCallback(async (next: RecreateProject[]) => {
        projectsRef.current = next;
        setProjects(next);
        await projectStore.setItem("list", next);
    }, []);

    const updateActiveProject = useCallback(
        async (updater: (project: RecreateProject) => RecreateProject) => {
            const id = activeIdRef.current;
            if (!id) return;
            const next = projectsRef.current.map((item) => (item.id === id ? updater({ ...item, updatedAt: Date.now() }) : item));
            await persistProjects(next);
        },
        [persistProjects],
    );

    const handlePickVideoFile = async (file: File | null) => {
        if (!file) return;
        if (!file.type.startsWith("video/")) {
            message.error(t("请上传 MP4 / MOV 视频"));
            return;
        }
        if (file.size > RECREATE_MAX_VIDEO_BYTES) {
            message.error(t("视频不能超过 500MB"));
            return;
        }
        try {
            const meta = await readVideoFileMeta(file);
            if (meta.durationSec > RECREATE_MAX_VIDEO_SECONDS) {
                message.error(t("视频时长不能超过 5 分钟"));
                return;
            }
            pendingSourceFileRef.current = file;
            setSourceFile(file);
            setSourcePreview(meta.previewUrl);
            setSourceMeta({ durationSec: meta.durationSec, width: meta.width, height: meta.height });
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("读取视频失败"));
        }
    };

    const handlePickCharacterFiles = async (files: FileList | File[] | null) => {
        if (!files?.length) return;
        const list = Array.from(files).filter((file) => file.type.startsWith("image/"));
        if (!list.length) {
            message.error(t("请上传角色图片"));
            return;
        }
        if (characters.length + list.length > RECREATE_MAX_CHARACTERS) {
            message.error(t("最多添加 8 个角色形象"));
            return;
        }
        try {
            const uploaded = await Promise.all(
                list.map(async (file, index) => {
                    const media = await uploadImage(file);
                    return {
                        id: nanoid(),
                        name: `${t("角色")}${characters.length + index + 1}`,
                        imageUrl: media.url,
                        storageKey: media.storageKey,
                    } satisfies RecreateCharacter;
                }),
            );
            setCharacters((current) => [...current, ...uploaded]);
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("上传角色失败"));
        }
    };

    const handleInsertAsset = async (payload: InsertAssetPayload) => {
        if (assetPickerMode === "video") {
            if (payload.kind !== "video" || !payload.url) {
                message.error(t("请选择视频素材"));
                return;
            }
            try {
                const response = await fetch(payload.url);
                const blob = await response.blob();
                const file = new File([blob], payload.title || "reference.mp4", { type: blob.type || "video/mp4" });
                await handlePickVideoFile(file);
                setAssetPickerOpen(false);
            } catch (error) {
                message.error(error instanceof Error ? error.message : t("读取素材失败"));
            }
            return;
        }
        if (payload.kind !== "image" || !payload.url) {
            message.error(t("请选择角色图片"));
            return;
        }
        if (characters.length >= RECREATE_MAX_CHARACTERS) {
            message.error(t("最多添加 8 个角色形象"));
            return;
        }
        setCharacters((current) => [
            ...current,
            { id: nanoid(), name: payload.title || `${t("角色")}${current.length + 1}`, imageUrl: payload.url!, storageKey: payload.storageKey },
        ]);
        setAssetPickerOpen(false);
    };

    const startRecreate = async () => {
        if (!sourceFile || !sourceMeta) {
            message.warning(t("请先上传参考视频"));
            return;
        }
        if (!characters.length) {
            message.warning(t("请至少上传一个替换形象"));
            return;
        }
        if (!config.textModel && !config.model) {
            openConfigDialog(false);
            message.warning(t("请先配置文本模型用于分镜分析"));
            return;
        }
        setStarting(true);
        try {
            const uploaded = await uploadAssetMediaFile(sourceFile, "recreate-source");
            const windows = buildSegmentWindows(sourceMeta.durationSec, maxSegmentSec);
            const midpoints = windows.map((item) => (item.startSec + item.endSec) / 2);
            const frames = await sampleVideoFrames(sourceFile, midpoints);
            const projectId = nanoid();
            const baseSegments: RecreateSegment[] = windows.map((item, index) => ({
                id: nanoid(),
                index,
                startSec: item.startSec,
                endSec: item.endSec,
                title: `${t("镜头")} ${index + 1}`,
                prompt: userPrompt || DEFAULT_PROMPT,
                previewUrl: frames[index],
                characterIds: characters.map((item) => item.id),
                status: "idle",
            }));
            const project: RecreateProject = {
                id: projectId,
                title: sourceFile.name.replace(/\.[^.]+$/, "") || t("未命名复刻"),
                createdAt: Date.now(),
                updatedAt: Date.now(),
                step: "analyze",
                sourceVideoUrl: uploaded.url,
                sourceFileName: sourceFile.name,
                durationSec: sourceMeta.durationSec,
                width: sourceMeta.width,
                height: sourceMeta.height,
                maxSegmentSec,
                userPrompt: userPrompt || DEFAULT_PROMPT,
                characters,
                segments: baseSegments,
                analysisStatus: "running",
            };
            await persistProjects([project, ...projectsRef.current]);
            setActiveId(projectId);
            pendingSourceFileRef.current = null;

            try {
                const raw = await analyzeRecreateStoryboard({
                    config: { ...config, model: config.textModel || config.model },
                    durationSec: sourceMeta.durationSec,
                    maxSegmentSec,
                    segmentCount: baseSegments.length,
                    userPrompt: userPrompt || DEFAULT_PROMPT,
                    characterNames: characters.map((item) => item.name),
                    frameDataUrls: frames,
                });
                const parsed = parseAnalysisJson(raw);
                const enriched = baseSegments.map((segment, index) => {
                    const hit = parsed[index];
                    return {
                        ...segment,
                        title: hit?.title?.trim() || segment.title,
                        prompt: hit?.prompt?.trim() || segment.prompt,
                        dialogue: hit?.dialogue?.trim() || "",
                        camera: hit?.camera?.trim() || "",
                    };
                });
                await persistProjects(
                    projectsRef.current.map((item) =>
                        item.id === projectId
                            ? { ...item, segments: enriched, analysisStatus: "done" as const, step: "materials" as const, updatedAt: Date.now() }
                            : item,
                    ),
                );
                message.success(t("原片分析完成，请确认素材设定"));
            } catch (error) {
                await persistProjects(
                    projectsRef.current.map((item) =>
                        item.id === projectId
                            ? {
                                  ...item,
                                  analysisStatus: "failed" as const,
                                  analysisError: error instanceof Error ? error.message : t("分镜分析失败"),
                                  step: "materials" as const,
                                  updatedAt: Date.now(),
                              }
                            : item,
                    ),
                );
                message.warning(t("自动分镜未完成，已生成可编辑镜头草稿"));
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("开始复刻失败"));
        } finally {
            setStarting(false);
        }
    };

    const generateSegment = async (segmentId: string) => {
        if (!activeProject) return;
        if (!config.videoModel) {
            openConfigDialog(false);
            message.warning(t("请先配置视频模型"));
            return;
        }
        const segment = activeProject.segments.find((item) => item.id === segmentId);
        if (!segment) return;
        const refs = activeProject.characters
            .filter((item) => segment.characterIds.includes(item.id))
            .map((item) => ({ id: item.id, name: item.name, type: "image/jpeg", url: item.imageUrl, storageKey: item.storageKey || "", dataUrl: item.imageUrl }));
        await updateActiveProject((project) => ({
            ...project,
            segments: project.segments.map((item) => (item.id === segmentId ? { ...item, status: "generating", error: undefined } : item)),
        }));
        try {
            const videoConfig = { ...config, model: config.videoModel || config.model };
            const done = await requestVideoGeneration(videoConfig, segment.prompt, { references: refs });
            await updateActiveProject((project) => ({
                ...project,
                segments: project.segments.map((item) =>
                    item.id === segmentId ? { ...item, status: "success", resultUrl: done.url, error: undefined } : item,
                ),
            }));
            message.success(t("片段生成完成"));
        } catch (error) {
            await updateActiveProject((project) => ({
                ...project,
                segments: project.segments.map((item) =>
                    item.id === segmentId
                        ? { ...item, status: "failed", error: error instanceof Error ? error.message : t("片段生成失败") }
                        : item,
                ),
            }));
            message.error(error instanceof Error ? error.message : t("片段生成失败"));
        }
    };

    const deleteProject = async (id: string) => {
        Modal.confirm({
            title: t("删除复刻项目"),
            content: t("删除后不可恢复，确认删除吗？"),
            okText: t("删除"),
            okButtonProps: { danger: true },
            cancelText: t("取消"),
            onOk: async () => {
                const next = projectsRef.current.filter((item) => item.id !== id);
                await persistProjects(next);
                if (activeIdRef.current === id) setActiveId(null);
            },
        });
    };

    if (activeProject) {
        return (
            <ProjectWorkspace
                project={activeProject}
                locale={locale}
                onBack={() => setActiveId(null)}
                onStepChange={(step) => void updateActiveProject((project) => ({ ...project, step }))}
                onSegmentPromptChange={(segmentId, prompt) =>
                    void updateActiveProject((project) => ({
                        ...project,
                        segments: project.segments.map((item) => (item.id === segmentId ? { ...item, prompt } : item)),
                    }))
                }
                onToggleCharacter={(segmentId, characterId) =>
                    void updateActiveProject((project) => ({
                        ...project,
                        segments: project.segments.map((item) => {
                            if (item.id !== segmentId) return item;
                            const exists = item.characterIds.includes(characterId);
                            return {
                                ...item,
                                characterIds: exists ? item.characterIds.filter((id) => id !== characterId) : [...item.characterIds, characterId],
                            };
                        }),
                    }))
                }
                onGenerateSegment={(segmentId) => void generateSegment(segmentId)}
                onDelete={() => void deleteProject(activeProject.id)}
            />
        );
    }

    return (
        <main className="mx-auto flex h-full w-full max-w-7xl flex-col gap-6 overflow-y-auto px-4 py-6 md:px-8">
            <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
                <section className="rounded-3xl border border-stone-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#141414] md:p-8">
                    <div className="inline-flex items-center gap-2 rounded-full bg-violet-500/10 px-3 py-1 text-xs font-medium text-violet-600 dark:text-violet-300">
                        <WandSparkles className="size-3.5" />
                        {t("复刻工作室")}
                    </div>
                    <h1 className="mt-4 text-3xl font-semibold tracking-tight text-stone-950 dark:text-white md:text-4xl">{t("复刻工作室")}</h1>
                    <p className="mt-3 max-w-xl text-sm leading-6 text-stone-500 dark:text-stone-400">
                        {t("复刻爆款视频的运镜、构图与节奏，替换成你的角色与内容，快速产出可发布成片。")}
                    </p>

                    <div className="mt-8 space-y-4">
                        <StepCard
                            index={1}
                            title={t("原片分析")}
                            description={t("AI 识别镜头、台词与角色，并按最长 15 / 30 秒切段，形成可编辑分镜。")}
                            icon={<Film className="size-5" />}
                        />
                        <StepCard
                            index={2}
                            title={t("素材设定")}
                            description={t("用你的角色形象替换原片人物，并为场景补充参考图。")}
                            icon={<Users className="size-5" />}
                        />
                        <StepCard
                            index={3}
                            title={t("视频列表")}
                            description={t("按镜头逐段生成，支持与原片对照，导出或加入画布继续创作。")}
                            icon={<Clapperboard className="size-5" />}
                        />
                    </div>
                </section>

                <section className="rounded-3xl border border-stone-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#141414] md:p-6">
                    <div className="flex items-start gap-3">
                        <span className="grid size-10 place-items-center rounded-2xl bg-gradient-to-br from-violet-500 to-sky-500 text-white">
                            <Sparkles className="size-5" />
                        </span>
                        <div>
                            <h2 className="text-lg font-semibold text-stone-950 dark:text-white">{t("一键复刻")}</h2>
                            <p className="mt-1 text-xs leading-5 text-stone-500 dark:text-stone-400">
                                {t("AI 导演会自动拆解原片，并将你上传的形象映射到镜头角色。本步主要消耗文本分析积分，不会自动生成全部成片。")}
                            </p>
                        </div>
                    </div>

                    <div className="mt-5 space-y-4">
                        <div>
                            <div className="mb-2 text-sm font-medium text-stone-700 dark:text-stone-200">{t("参考视频")}</div>
                            <input ref={videoInputRef} type="file" accept="video/mp4,video/quicktime,video/*" className="hidden" onChange={(event) => void handlePickVideoFile(event.target.files?.[0] || null)} />
                            <div
                                className={cn(
                                    "rounded-2xl border border-dashed p-4 transition",
                                    dragging ? "border-violet-400 bg-violet-500/5" : "border-stone-200 dark:border-white/[0.1]",
                                )}
                                onDragOver={(event) => {
                                    event.preventDefault();
                                    setDragging(true);
                                }}
                                onDragLeave={() => setDragging(false)}
                                onDrop={(event: ReactDragEvent<HTMLDivElement>) => {
                                    event.preventDefault();
                                    setDragging(false);
                                    void handlePickVideoFile(event.dataTransfer.files?.[0] || null);
                                }}
                            >
                                {sourcePreview ? (
                                    <div className="flex items-center gap-3">
                                        <img src={sourcePreview} alt="" className="h-16 w-28 rounded-xl object-cover" />
                                        <div className="min-w-0 flex-1">
                                            <div className="truncate text-sm font-medium text-stone-900 dark:text-white">{sourceFile?.name}</div>
                                            <div className="mt-1 text-xs text-stone-500">
                                                {sourceMeta ? `${formatClock(sourceMeta.durationSec)} · ${sourceMeta.width}×${sourceMeta.height}` : null}
                                            </div>
                                            <button type="button" className="mt-2 cursor-pointer text-xs text-violet-600 dark:text-violet-300" onClick={() => videoInputRef.current?.click()}>
                                                {t("重新选择")}
                                            </button>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="flex flex-col items-center gap-2 py-4 text-center">
                                        <Upload className="size-6 text-stone-400" />
                                        <div className="text-sm text-stone-600 dark:text-stone-300">{t("拖拽上传 MP4 / MOV，最长 5 分钟，最大 500MB")}</div>
                                        <div className="flex flex-wrap justify-center gap-2 pt-1">
                                            <button type="button" className="cursor-pointer rounded-full border border-stone-200 px-3 py-1.5 text-xs dark:border-white/[0.12]" onClick={() => videoInputRef.current?.click()}>
                                                {t("上传视频")}
                                            </button>
                                            <button
                                                type="button"
                                                className="cursor-pointer rounded-full border border-stone-200 px-3 py-1.5 text-xs dark:border-white/[0.12]"
                                                onClick={() => {
                                                    setAssetPickerMode("video");
                                                    setAssetPickerTab("my-assets");
                                                    setAssetPickerOpen(true);
                                                }}
                                            >
                                                {t("从作品选择")}
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div>
                            <div className="mb-2 flex items-center justify-between">
                                <div className="text-sm font-medium text-stone-700 dark:text-stone-200">{t("替换形象")}</div>
                                <div className="text-xs text-stone-400">{characters.length}/{RECREATE_MAX_CHARACTERS}</div>
                            </div>
                            <input ref={characterInputRef} type="file" accept="image/*" multiple className="hidden" onChange={(event) => void handlePickCharacterFiles(event.target.files)} />
                            <div className="flex flex-wrap gap-2">
                                {characters.map((item) => (
                                    <div key={item.id} className="group relative h-16 w-16 overflow-hidden rounded-2xl border border-stone-200 dark:border-white/[0.1]">
                                        <img src={item.imageUrl} alt={item.name} className="h-full w-full object-cover" />
                                        <button
                                            type="button"
                                            className="absolute inset-x-0 bottom-0 cursor-pointer bg-black/55 py-0.5 text-[10px] text-white opacity-0 transition group-hover:opacity-100"
                                            onClick={() => setCharacters((current) => current.filter((row) => row.id !== item.id))}
                                        >
                                            {t("移除")}
                                        </button>
                                    </div>
                                ))}
                                <button
                                    type="button"
                                    className="grid h-16 w-16 cursor-pointer place-items-center rounded-2xl border border-dashed border-stone-300 text-stone-400 dark:border-white/[0.16]"
                                    onClick={() => characterInputRef.current?.click()}
                                >
                                    <Plus className="size-5" />
                                </button>
                                <button
                                    type="button"
                                    className="grid h-16 w-16 cursor-pointer place-items-center rounded-2xl border border-stone-200 text-stone-500 dark:border-white/[0.12] dark:text-stone-300"
                                    onClick={() => {
                                        setAssetPickerMode("character");
                                        setAssetPickerTab("my-assets");
                                        setAssetPickerOpen(true);
                                    }}
                                >
                                    <Images className="size-5" />
                                </button>
                            </div>
                            <p className="mt-2 text-xs text-stone-400">{t("支持多角色；可从角色库 / 我的素材选择。")}</p>
                        </div>

                        <div>
                            <div className="mb-2 text-sm font-medium text-stone-700 dark:text-stone-200">{t("分段时长")}</div>
                            <div className="grid grid-cols-2 gap-2">
                                {([15, 30] as const).map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        className={cn(
                                            "cursor-pointer rounded-xl border px-3 py-2.5 text-sm transition",
                                            maxSegmentSec === value
                                                ? "border-violet-500 bg-violet-500/10 text-violet-700 dark:text-violet-300"
                                                : "border-stone-200 text-stone-600 dark:border-white/[0.1] dark:text-stone-300",
                                        )}
                                        onClick={() => setMaxSegmentSec(value)}
                                    >
                                        {value}s{value === 30 ? ` · ${t("全模型友好")}` : ` · ${t("标准")}`}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div>
                            <div className="mb-2 text-sm font-medium text-stone-700 dark:text-stone-200">{t("补充说明")}</div>
                            <Input.TextArea
                                value={userPrompt}
                                onChange={(event) => setUserPrompt(event.target.value)}
                                autoSize={{ minRows: 3, maxRows: 5 }}
                                placeholder={DEFAULT_PROMPT}
                            />
                        </div>

                        <button
                            type="button"
                            disabled={starting}
                            className="inline-flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-600 to-sky-500 text-sm font-semibold text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
                            onClick={() => void startRecreate()}
                        >
                            {starting ? <LoaderCircle className="size-4 animate-spin" /> : <Play className="size-4" />}
                            {starting ? t("分析中...") : t("开始复刻")}
                        </button>
                        <p className="text-center text-[11px] leading-5 text-stone-400">
                            {t("也可跳过一键流程，进入项目后按「分析 → 素材 → 片段」三步手动推进。")}
                        </p>
                    </div>
                </section>
            </div>

            <section className="rounded-3xl border border-stone-200 bg-white p-5 dark:border-white/[0.08] dark:bg-[#141414] md:p-6">
                <div className="mb-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <FolderOpen className="size-4 text-stone-400" />
                        <h2 className="text-base font-semibold text-stone-950 dark:text-white">{t("复刻项目")}</h2>
                    </div>
                    <span className="text-xs text-stone-400">{projects.length}</span>
                </div>
                {projects.length === 0 ? (
                    <Empty description={t("还没有复刻项目。上传参考视频后点击开始复刻。")} image={Empty.PRESENTED_IMAGE_SIMPLE} />
                ) : (
                    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                        {projects.map((project) => (
                            <button
                                key={project.id}
                                type="button"
                                className="cursor-pointer rounded-2xl border border-stone-200 p-4 text-left transition hover:border-violet-300 dark:border-white/[0.08] dark:hover:border-violet-400/40"
                                onClick={() => setActiveId(project.id)}
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <div className="truncate text-sm font-medium text-stone-900 dark:text-white">{project.title}</div>
                                        <div className="mt-1 text-xs text-stone-500">
                                            {formatClock(project.durationSec)} · {project.segments.length} {t("个镜头")} · {stepLabel(project.step)}
                                        </div>
                                    </div>
                                    <span
                                        className="cursor-pointer rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-red-500 dark:hover:bg-white/10"
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            void deleteProject(project.id);
                                        }}
                                    >
                                        <Trash2 className="size-4" />
                                    </span>
                                </div>
                            </button>
                        ))}
                    </div>
                )}
            </section>

            <AssetPickerModal
                open={assetPickerOpen}
                defaultTab={assetPickerTab}
                onInsert={handleInsertAsset}
                onClose={() => setAssetPickerOpen(false)}
            />
        </main>
    );
}

function stepLabel(step: RecreateStep) {
    if (step === "analyze") return t("原片分析");
    if (step === "materials") return t("素材设定");
    return t("视频列表");
}

function StepCard({ index, title, description, icon }: { index: number; title: string; description: string; icon: ReactNode }) {
    return (
        <div className="flex gap-4 rounded-2xl border border-stone-200 bg-stone-50/80 p-4 dark:border-white/[0.08] dark:bg-white/[0.03]">
            <div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-white text-violet-600 shadow-sm dark:bg-[#1b1b1b] dark:text-violet-300">
                {icon}
            </div>
            <div>
                <div className="text-sm font-semibold text-stone-950 dark:text-white">
                    {index}. {title}
                </div>
                <p className="mt-1 text-xs leading-5 text-stone-500 dark:text-stone-400">{description}</p>
            </div>
        </div>
    );
}

function ProjectWorkspace({
    project,
    locale,
    onBack,
    onStepChange,
    onSegmentPromptChange,
    onToggleCharacter,
    onGenerateSegment,
    onDelete,
}: {
    project: RecreateProject;
    locale: string;
    onBack: () => void;
    onStepChange: (step: RecreateStep) => void;
    onSegmentPromptChange: (segmentId: string, prompt: string) => void;
    onToggleCharacter: (segmentId: string, characterId: string) => void;
    onGenerateSegment: (segmentId: string) => void;
    onDelete: () => void;
}) {
    void locale;
    const steps: RecreateStep[] = ["analyze", "materials", "videos"];

    return (
        <main className="mx-auto flex h-full w-full max-w-7xl flex-col gap-5 overflow-y-auto px-4 py-6 md:px-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <button type="button" className="cursor-pointer text-xs text-stone-500 hover:text-stone-900 dark:hover:text-white" onClick={onBack}>
                        ← {t("返回工作室")}
                    </button>
                    <h1 className="mt-2 text-2xl font-semibold text-stone-950 dark:text-white">{project.title}</h1>
                    <p className="mt-1 text-xs text-stone-500">
                        {formatClock(project.durationSec)} · {project.maxSegmentSec}s/{t("段")} · {project.segments.length} {t("个镜头")}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <Link href="/canvas" className="cursor-pointer rounded-full border border-stone-200 px-3 py-1.5 text-xs dark:border-white/[0.12]">
                        {t("前往画布")}
                    </Link>
                    <button type="button" className="cursor-pointer rounded-full border border-red-200 px-3 py-1.5 text-xs text-red-600 dark:border-red-500/30" onClick={onDelete}>
                        {t("删除项目")}
                    </button>
                </div>
            </div>

            <div className="flex flex-wrap gap-2">
                {steps.map((step) => (
                    <button
                        key={step}
                        type="button"
                        className={cn(
                            "cursor-pointer rounded-full px-3 py-1.5 text-xs transition",
                            project.step === step ? "bg-stone-950 text-white dark:bg-white dark:!text-stone-950" : "bg-stone-100 text-stone-600 dark:bg-white/10 dark:text-stone-300",
                        )}
                        onClick={() => onStepChange(step)}
                    >
                        {stepLabel(step)}
                    </button>
                ))}
            </div>

            {project.step === "analyze" ? (
                <section className="rounded-3xl border border-stone-200 bg-white p-5 dark:border-white/[0.08] dark:bg-[#141414]">
                    <div className="flex items-center gap-2 text-sm font-medium text-stone-900 dark:text-white">
                        <Film className="size-4" />
                        {t("原片分析")}
                    </div>
                    <p className="mt-2 text-xs text-stone-500">
                        {project.analysisStatus === "running"
                            ? t("正在分析镜头结构…")
                            : project.analysisStatus === "failed"
                              ? project.analysisError || t("分析失败，可继续编辑镜头草稿")
                              : t("分析已完成。可切换到素材设定，确认角色映射。")}
                    </p>
                    <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                        {project.segments.map((segment) => (
                            <div key={segment.id} className="overflow-hidden rounded-2xl border border-stone-200 dark:border-white/[0.08]">
                                {segment.previewUrl ? <img src={segment.previewUrl} alt="" className="h-36 w-full object-cover" /> : <div className="grid h-36 place-items-center bg-stone-100 dark:bg-white/5"><VideoIcon className="size-6 text-stone-400" /></div>}
                                <div className="space-y-1 p-3">
                                    <div className="text-sm font-medium text-stone-900 dark:text-white">{segment.title}</div>
                                    <div className="text-xs text-stone-500">
                                        {formatClock(segment.startSec)} - {formatClock(segment.endSec)}
                                    </div>
                                    {segment.camera ? <div className="text-xs text-stone-500">{segment.camera}</div> : null}
                                </div>
                            </div>
                        ))}
                    </div>
                    <button type="button" className="mt-4 cursor-pointer rounded-xl bg-violet-600 px-4 py-2 text-sm text-white" onClick={() => onStepChange("materials")}>
                        {t("下一步：素材设定")}
                    </button>
                </section>
            ) : null}

            {project.step === "materials" ? (
                <section className="rounded-3xl border border-stone-200 bg-white p-5 dark:border-white/[0.08] dark:bg-[#141414]">
                    <div className="flex items-center gap-2 text-sm font-medium text-stone-900 dark:text-white">
                        <ImagePlus className="size-4" />
                        {t("素材设定")}
                    </div>
                    <p className="mt-2 text-xs text-stone-500">{t("为每个镜头勾选参与生成的角色形象。")}</p>
                    <div className="mt-4 space-y-3">
                        {project.segments.map((segment) => (
                            <div key={segment.id} className="rounded-2xl border border-stone-200 p-4 dark:border-white/[0.08]">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="text-sm font-medium text-stone-900 dark:text-white">{segment.title}</div>
                                    <div className="text-xs text-stone-500">
                                        {formatClock(segment.startSec)} - {formatClock(segment.endSec)}
                                    </div>
                                </div>
                                <div className="mt-3 flex flex-wrap gap-2">
                                    {project.characters.map((character) => {
                                        const active = segment.characterIds.includes(character.id);
                                        return (
                                            <button
                                                key={character.id}
                                                type="button"
                                                className={cn(
                                                    "cursor-pointer overflow-hidden rounded-xl border",
                                                    active ? "border-violet-500 ring-2 ring-violet-500/30" : "border-stone-200 dark:border-white/[0.1]",
                                                )}
                                                onClick={() => onToggleCharacter(segment.id, character.id)}
                                            >
                                                <img src={character.imageUrl} alt={character.name} className="h-14 w-14 object-cover" />
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}
                    </div>
                    <button type="button" className="mt-4 cursor-pointer rounded-xl bg-violet-600 px-4 py-2 text-sm text-white" onClick={() => onStepChange("videos")}>
                        {t("下一步：视频列表")}
                    </button>
                </section>
            ) : null}

            {project.step === "videos" ? (
                <section className="rounded-3xl border border-stone-200 bg-white p-5 dark:border-white/[0.08] dark:bg-[#141414]">
                    <div className="flex items-center gap-2 text-sm font-medium text-stone-900 dark:text-white">
                        <Clapperboard className="size-4" />
                        {t("视频列表")}
                    </div>
                    <p className="mt-2 text-xs text-stone-500">{t("逐段生成，可修改提示词后重试。生成消耗视频模型积分。")}</p>
                    <div className="mt-4 space-y-4">
                        {project.segments.map((segment) => (
                            <div key={segment.id} className="grid gap-4 rounded-2xl border border-stone-200 p-4 dark:border-white/[0.08] lg:grid-cols-[180px_1fr]">
                                <div className="overflow-hidden rounded-xl bg-stone-100 dark:bg-white/5">
                                    {segment.resultUrl ? (
                                        <video src={segment.resultUrl} controls className="h-full w-full object-cover" />
                                    ) : segment.previewUrl ? (
                                        <img src={segment.previewUrl} alt="" className="h-36 w-full object-cover lg:h-full" />
                                    ) : (
                                        <div className="grid h-36 place-items-center"><VideoIcon className="size-6 text-stone-400" /></div>
                                    )}
                                </div>
                                <div className="space-y-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div>
                                            <div className="text-sm font-medium text-stone-900 dark:text-white">{segment.title}</div>
                                            <div className="text-xs text-stone-500">
                                                {formatClock(segment.startSec)} - {formatClock(segment.endSec)} · {segmentStatusLabel(segment.status)}
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            disabled={segment.status === "generating"}
                                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-stone-950 px-3 py-1.5 text-xs text-white disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:!text-stone-950"
                                            onClick={() => onGenerateSegment(segment.id)}
                                        >
                                            {segment.status === "generating" ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                                            {segment.status === "generating" ? t("生成中") : segment.resultUrl ? t("重新生成") : t("生成片段")}
                                        </button>
                                    </div>
                                    <Input.TextArea value={segment.prompt} autoSize={{ minRows: 3, maxRows: 6 }} onChange={(event) => onSegmentPromptChange(segment.id, event.target.value)} />
                                    {segment.error ? <div className="text-xs text-red-500">{segment.error}</div> : null}
                                </div>
                            </div>
                        ))}
                    </div>
                </section>
            ) : null}
        </main>
    );
}

function segmentStatusLabel(status: RecreateSegment["status"]) {
    if (status === "generating") return t("生成中");
    if (status === "success") return t("已完成");
    if (status === "failed") return t("失败");
    return t("待生成");
}
