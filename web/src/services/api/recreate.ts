import { t } from "@/i18n";
import { buildApiUrl, channelIdForActiveModel, type AiConfig } from "@/stores/use-config-store";

type ChatCompletionPayload = {
    code?: number | string;
    msg?: string;
    message?: string;
    choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
    data?: { choices?: Array<{ message?: { content?: string } }> };
};

function aiApiUrl(config: AiConfig, path: string) {
    const channel = config.localChannels.find((item) => item.id === channelIdForActiveModel(config));
    return buildApiUrl(channel?.baseUrl || config.baseUrl, path);
}

function aiHeaders(config: AiConfig) {
    const channel = config.localChannels.find((item) => item.id === channelIdForActiveModel(config));
    const key = channel?.apiKey || config.apiKey;
    return {
        "Content-Type": "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(channelIdForActiveModel(config) ? { "X-Channel-Id": channelIdForActiveModel(config) } : {}),
    };
}

function readContent(payload: ChatCompletionPayload) {
    const message = payload.choices?.[0]?.message || payload.data?.choices?.[0]?.message;
    const content = message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
        return content.map((part) => (typeof part === "string" ? part : part.text || "")).join("\n").trim();
    }
    return "";
}

export async function analyzeRecreateStoryboard(params: {
    config: AiConfig;
    durationSec: number;
    maxSegmentSec: 15 | 30;
    segmentCount: number;
    userPrompt: string;
    characterNames: string[];
    frameDataUrls: string[];
    signal?: AbortSignal;
}) {
    const { config, durationSec, maxSegmentSec, segmentCount, userPrompt, characterNames, frameDataUrls, signal } = params;
    const model = config.textModel || config.model;
    if (!model) throw new Error(t("请先在配置中设置文本模型"));

    const system = [
        "你是影视分镜导演，负责把爆款参考视频拆成可复刻的镜头清单。",
        "只输出 JSON 数组，不要解释。每项字段：title, prompt, dialogue, camera。",
        "prompt 必须可直接用于图生视频/参考生视频，写清主体、场景、运镜、节奏，并保留原片结构但替换为用户角色。",
        `视频总时长约 ${durationSec.toFixed(1)} 秒，按每段不超过 ${maxSegmentSec} 秒切成 ${segmentCount} 段。`,
        characterNames.length ? `用户角色：${characterNames.join("、")}` : "用户尚未指定角色名，用「角色A/角色B」占位。",
        userPrompt ? `用户附加要求：${userPrompt}` : "",
    ]
        .filter(Boolean)
        .join("\n");

    const content: Array<Record<string, unknown>> = [
        {
            type: "text",
            text: `请根据参考视频关键帧，输出长度为 ${segmentCount} 的分镜 JSON 数组。`,
        },
        ...frameDataUrls.slice(0, 8).map((url) => ({
            type: "image_url",
            image_url: { url },
        })),
    ];

    const body = {
        model,
        temperature: 0.4,
        messages: [
            { role: "system", content: system },
            { role: "user", content },
        ],
    };

    const requestConfig = { ...config, model };
    const response = await fetch(aiApiUrl(requestConfig, "/chat/completions"), {
        method: "POST",
        headers: aiHeaders(requestConfig),
        body: JSON.stringify(body),
        signal,
    });
    const rawText = await response.text();
    let payload: ChatCompletionPayload = {};
    try {
        payload = JSON.parse(rawText) as ChatCompletionPayload;
    } catch {
        throw new Error(t("分镜分析返回异常"));
    }
    if (!response.ok || (typeof payload.code === "number" && payload.code !== 0)) {
        throw new Error(payload.msg || payload.message || t("分镜分析失败"));
    }
    const text = readContent(payload);
    if (!text) throw new Error(t("分镜分析没有返回内容"));
    return text;
}
