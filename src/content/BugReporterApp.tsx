import {
	AlertTriangle,
	Camera,
	Check,
	CheckCircle2,
	Copy,
	Eraser,
	ExternalLink,
	History,
	Loader2,
	LogOut,
	Moon,
	PenLine,
	Send,
	Square,
	Sun,
	Type,
	User,
	UserCheck,
	Video,
	X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	type DiagnosticsSnapshot,
	type RecordedVideoPayload,
	type RuntimeRequest,
	type RuntimeResponse,
	type ScreenRecordingStatus,
	type TrelloBoard,
	type TrelloCard,
	type TrelloLabel,
	type TrelloList,
	type TrelloMember,
} from "../types";

type Props = {
	diagnostics: DiagnosticsSnapshot;
	initialScreenshot?: string;
	onClose: () => void;
};

function sendRuntimeMessage<T>(
	message: RuntimeRequest,
): Promise<RuntimeResponse<T>> {
	return chrome.runtime.sendMessage(message);
}

function formatRecord(record: Record<string, string>) {
	const entries = Object.entries(record);
	if (!entries.length) return "No values captured.";

	return entries.map(([key, value]) => `- ${key}: ${value}`).join("\n");
}

function buildDescription(
	diagnostics: DiagnosticsSnapshot,
	bugDetails: string,
) {
	const env = diagnostics.environment;
	const logLines = diagnostics.logs.length
		? diagnostics.logs
				.map(
					(log) =>
						`- [${log.timestamp}] ${log.level.toUpperCase()} ${log.source ? `(${log.source})` : ""}: ${log.message}`,
				)
				.join("\n")
		: "No console or failed network logs captured.";

	return [
		"## Bug Details",
		bugDetails.trim() || "No details provided.",
		"",
		"## Environment",
		`- URL: ${env.url}`,
		`- User Agent: ${env.userAgent}`,
		`- Platform: ${env.platform}`,
		`- Language: ${env.language}`,
		`- Screen: ${env.screen}`,
		`- Viewport: ${env.viewport}`,
		`- Captured At: ${env.timestamp}`,
		"",
		"## Console Logs & Failed Network Requests",
		logLines,
		"",
		"## Local Storage",
		formatRecord(diagnostics.storage.localStorage),
		"",
		"## Session Storage",
		formatRecord(diagnostics.storage.sessionStorage),
	].join("\n");
}

function getCanvasPoint(event: React.PointerEvent<HTMLCanvasElement>) {
	const rect = event.currentTarget.getBoundingClientRect();
	return {
		x:
			(event.clientX - rect.left) *
			(event.currentTarget.width / rect.width),
		y:
			(event.clientY - rect.top) *
			(event.currentTarget.height / rect.height),
	};
}

function getDisplayName(member: TrelloMember) {
	return member.fullName?.trim() || member.username;
}

function getTrelloLabelColor(color: string | null) {
	const colors: Record<string, string> = {
		green: "#61bd4f",
		yellow: "#f2d600",
		orange: "#ff9f1a",
		red: "#eb5a46",
		purple: "#c377e0",
		blue: "#0079bf",
		sky: "#00c2e0",
		lime: "#51e898",
		pink: "#ff78cb",
		black: "#344563",
	};
	return color ? (colors[color] ?? color) : "#94a3b8";
}

type CropRect = { x: number; y: number; width: number; height: number };
type EditAction = "crop" | "draw";
type TextDraft = { x: number; y: number; value: string };
type ReportHistoryItem = {
	id: string;
	title: string;
	detail: string;
	boardName: string;
	listName: string;
	url: string;
	createdAt: string;
};

const REPORT_HISTORY_STORAGE_KEY = "mioBugReporter.history";
const THEME_STORAGE_KEY = "mioBugReporter.theme";
const TRELLO_SELECTION_STORAGE_KEY = "mioBugReporter.trelloSelection";
const MAX_REPORT_HISTORY_ITEMS = 30;

function normalizeCropRect(
	start: { x: number; y: number },
	end: { x: number; y: number },
	canvas: HTMLCanvasElement,
): CropRect {
	const x1 = Math.max(0, Math.min(canvas.width, start.x));
	const y1 = Math.max(0, Math.min(canvas.height, start.y));
	const x2 = Math.max(0, Math.min(canvas.width, end.x));
	const y2 = Math.max(0, Math.min(canvas.height, end.y));

	return {
		x: Math.min(x1, x2),
		y: Math.min(y1, y2),
		width: Math.abs(x2 - x1),
		height: Math.abs(y2 - y1),
	};
}

function getFullCropRect(canvas: { width: number; height: number }): CropRect {
	return { x: 0, y: 0, width: canvas.width, height: canvas.height };
}

function getCropCorners(rect: CropRect) {
	return {
		nw: { x: rect.x, y: rect.y },
		ne: { x: rect.x + rect.width, y: rect.y },
		sw: { x: rect.x, y: rect.y + rect.height },
		se: { x: rect.x + rect.width, y: rect.y + rect.height },
	};
}

function getNearestCropCorner(
	point: { x: number; y: number },
	rect: CropRect,
	canvas: HTMLCanvasElement,
) {
	const threshold = Math.max(
		32,
		Math.min(canvas.width, canvas.height) * 0.045,
	);
	const corners = getCropCorners(rect);
	const entries = Object.entries(corners) as Array<
		[keyof ReturnType<typeof getCropCorners>, { x: number; y: number }]
	>;
	const nearest = entries.find(
		([, corner]) =>
			Math.hypot(point.x - corner.x, point.y - corner.y) <= threshold,
	);
	return nearest?.[0] ?? null;
}

type CropCorner = keyof ReturnType<typeof getCropCorners>;

function getOppositeCorner(corner: CropCorner, rect: CropRect) {
	const corners = getCropCorners(rect);
	if (corner === "nw") return corners.se;
	if (corner === "ne") return corners.sw;
	if (corner === "sw") return corners.ne;
	return corners.nw;
}

function getCropStyle(
	rect: CropRect,
	canvas: { width: number; height: number } | null,
): React.CSSProperties {
	if (!canvas || !canvas.width || !canvas.height) return {};

	return {
		left: `${(rect.x / canvas.width) * 100}%`,
		top: `${(rect.y / canvas.height) * 100}%`,
		width: `${(rect.width / canvas.width) * 100}%`,
		height: `${(rect.height / canvas.height) * 100}%`,
	};
}

function isPointInsideCropRect(
	point: { x: number; y: number },
	rect: CropRect,
) {
	return (
		point.x >= rect.x &&
		point.x <= rect.x + rect.width &&
		point.y >= rect.y &&
		point.y <= rect.y + rect.height
	);
}

function getCursorForCropCorner(corner: CropCorner | null) {
	if (corner === "nw" || corner === "se") return "nwse-resize";
	if (corner === "ne" || corner === "sw") return "nesw-resize";
	return "crosshair";
}

function getTextDraftStyle(
	draft: TextDraft,
	canvas: { width: number; height: number } | null,
): React.CSSProperties {
	if (!canvas || !canvas.width || !canvas.height) return {};

	return {
		left: `${(draft.x / canvas.width) * 100}%`,
		top: `${(draft.y / canvas.height) * 100}%`,
	};
}

function loadReportHistory(): ReportHistoryItem[] {
	try {
		const raw = window.localStorage.getItem(REPORT_HISTORY_STORAGE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

function saveReportHistory(items: ReportHistoryItem[]) {
	window.localStorage.setItem(
		REPORT_HISTORY_STORAGE_KEY,
		JSON.stringify(items.slice(0, MAX_REPORT_HISTORY_ITEMS)),
	);
}

function loadTrelloSelection() {
	try {
		const raw = window.localStorage.getItem(TRELLO_SELECTION_STORAGE_KEY);
		if (!raw) return { boardId: "", listId: "" };
		const parsed = JSON.parse(raw) as Partial<{
			boardId: string;
			listId: string;
		}>;
		return {
			boardId: typeof parsed.boardId === "string" ? parsed.boardId : "",
			listId: typeof parsed.listId === "string" ? parsed.listId : "",
		};
	} catch {
		return { boardId: "", listId: "" };
	}
}

function saveTrelloSelection(boardId: string, listId: string) {
	try {
		window.localStorage.setItem(
			TRELLO_SELECTION_STORAGE_KEY,
			JSON.stringify({ boardId, listId }),
		);
	} catch {
		// Trello selection persistence is best-effort only.
	}
}

function formatDuration(totalSeconds: number) {
	const minutes = Math.floor(totalSeconds / 60)
		.toString()
		.padStart(2, "0");
	const seconds = Math.floor(totalSeconds % 60)
		.toString()
		.padStart(2, "0");
	return `${minutes}:${seconds}`;
}

function formatBytes(bytes: number) {
	if (bytes < 1024 * 1024)
		return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function BugReporterApp({
	diagnostics,
	initialScreenshot = "",
	onClose,
}: Props) {
	const [title, setTitle] = useState("");
	const [bugDetails, setBugDetails] = useState("");
	const [boards, setBoards] = useState<TrelloBoard[]>([]);
	const [lists, setLists] = useState<TrelloList[]>([]);
	const [labels, setLabels] = useState<TrelloLabel[]>([]);
	const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
	const [boardMembers, setBoardMembers] = useState<TrelloMember[]>([]);
	const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
	const [selectedBoard, setSelectedBoard] = useState("");
	const [selectedList, setSelectedList] = useState("");
	const [screenshot, setScreenshot] = useState(initialScreenshot);
	const [attachScreenshot, setAttachScreenshot] = useState(true);
	const [isAnnotating, setIsAnnotating] = useState(false);
	const editActionRef = useRef<EditAction | null>(null);
	const [isDrawing, setIsDrawing] = useState(false);
	const [cropRect, setCropRect] = useState<CropRect | null>(null);
	const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
	const [editorCursor, setEditorCursor] = useState("crosshair");
	const [isTextMode, setIsTextMode] = useState(false);
	const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
	const cropStartRef = useRef<{ x: number; y: number } | null>(null);
	const cropAnchorRef = useRef<{ x: number; y: number } | null>(null);
	const cropCornerRef = useRef<CropCorner | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const imageRef = useRef<HTMLImageElement | null>(null);
	const lastPointRef = useRef<{ x: number; y: number } | null>(null);
	const [loading, setLoading] = useState(true);
	const [connectingTrello, setConnectingTrello] = useState(false);
	const [trelloMember, setTrelloMember] = useState<TrelloMember | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [status, setStatus] = useState<{
		type: "success" | "error";
		message: string;
		link?: string;
	} | null>(null);
	const [copiedLink, setCopiedLink] = useState(false);
	const [showHistory, setShowHistory] = useState(false);
	const [reportHistory, setReportHistory] = useState<ReportHistoryItem[]>(
		() => loadReportHistory(),
	);
	const [recording, setRecording] = useState(false);
	const [recordingMinimized, setRecordingMinimized] = useState(false);
	const [recordingSeconds, setRecordingSeconds] = useState(0);
	const [recordedVideo, setRecordedVideo] =
		useState<RecordedVideoPayload | null>(null);
	const [recordingBusy, setRecordingBusy] = useState(false);
	const [theme, setTheme] = useState<"light" | "dark">(() => {
		try {
			return window.localStorage.getItem(THEME_STORAGE_KEY) === "dark"
				? "dark"
				: "light";
		} catch {
			return "light";
		}
	});
	const recordingStartedAtRef = useRef<number | null>(null);

	const description = useMemo(
		() => buildDescription(diagnostics, bugDetails),
		[diagnostics, bugDetails],
	);
	const trelloTitle = title.trim();
	const isDarkMode = theme === "dark";

	function toggleTheme() {
		setTheme((current) => {
			const next = current === "dark" ? "light" : "dark";
			try {
				window.localStorage.setItem(THEME_STORAGE_KEY, next);
			} catch {
				// Theme persistence is best-effort only.
			}
			return next;
		});
	}

	useEffect(() => {
		async function bootstrap() {
			try {
				setLoading(true);
				const memberResponse =
					await sendRuntimeMessage<TrelloMember | null>({
						type: "TRELLO_GET_MEMBER",
					});
				if (memberResponse.ok && memberResponse.data)
					setTrelloMember(memberResponse.data);

				const boardsResponse = await sendRuntimeMessage<TrelloBoard[]>({
					type: "TRELLO_GET_BOARDS",
				});

				if (!boardsResponse.ok || !boardsResponse.data)
					throw new Error(
						boardsResponse.error || "Could not load Trello boards.",
					);

				setBoards(boardsResponse.data);

				const savedSelection = loadTrelloSelection();
				const savedBoardExists = boardsResponse.data.some(
					(board) => board.id === savedSelection.boardId,
				);
				const defaultBoard = savedBoardExists
					? savedSelection.boardId
					: (boardsResponse.data[0]?.id ?? "");
				setSelectedBoard(defaultBoard);

				const recordingResponse =
					await sendRuntimeMessage<ScreenRecordingStatus>({
						type: "GET_SCREEN_RECORDING_STATUS",
					});
				if (
					recordingResponse.ok &&
					recordingResponse.data?.recording &&
					recordingResponse.data.startedAt
				) {
					recordingStartedAtRef.current =
						recordingResponse.data.startedAt;
					setRecordingSeconds(
						Math.floor(
							(Date.now() - recordingResponse.data.startedAt) /
								1000,
						),
					);
					setRecording(true);
					setRecordingMinimized(true);
				}
			} catch (error) {
				setStatus({
					type: "error",
					message:
						error instanceof Error
							? error.message
							: "Connect Trello from this form or from the extension popup, then try again.",
				});
			} finally {
				setLoading(false);
			}
		}

		bootstrap();
	}, []);

	useEffect(() => {
		if (!recording) return undefined;

		const intervalId = window.setInterval(() => {
			if (!recordingStartedAtRef.current) return;
			setRecordingSeconds(
				Math.floor((Date.now() - recordingStartedAtRef.current) / 1000),
			);
		}, 500);

		return () => window.clearInterval(intervalId);
	}, [recording]);

	useEffect(() => {
		async function loadBoardMetadata() {
			if (!selectedBoard) return;
			const [listsResponse, labelsResponse, membersResponse] =
				await Promise.all([
					sendRuntimeMessage<TrelloList[]>({
						type: "TRELLO_GET_LISTS",
						boardId: selectedBoard,
					}),
					sendRuntimeMessage<TrelloLabel[]>({
						type: "TRELLO_GET_LABELS",
						boardId: selectedBoard,
					}),
					sendRuntimeMessage<TrelloMember[]>({
						type: "TRELLO_GET_BOARD_MEMBERS",
						boardId: selectedBoard,
					}),
				]);

			if (!listsResponse.ok || !listsResponse.data) {
				setStatus({
					type: "error",
					message: listsResponse.error || "Could not load lists.",
				});
				return;
			}

			const savedSelection = loadTrelloSelection();
			const savedListExists =
				savedSelection.boardId === selectedBoard &&
				listsResponse.data.some((list) => list.id === savedSelection.listId);
			const nextList = savedListExists
				? savedSelection.listId
				: (listsResponse.data[0]?.id ?? "");

			setLists(listsResponse.data);
			setSelectedList(nextList);
			if (selectedBoard && nextList) saveTrelloSelection(selectedBoard, nextList);

			if (!labelsResponse.ok || !labelsResponse.data) {
				setLabels([]);
				setSelectedLabels([]);
				setStatus({
					type: "error",
					message:
						labelsResponse.error || "Could not load board labels.",
				});
				return;
			}

			setLabels(labelsResponse.data);
			setSelectedLabels([]);

			if (!membersResponse.ok || !membersResponse.data) {
				setBoardMembers([]);
				setSelectedMembers([]);
				setStatus({
					type: "error",
					message:
						membersResponse.error ||
						"Could not load board members.",
				});
				return;
			}

			setBoardMembers(membersResponse.data);
			setSelectedMembers([]);
		}

		loadBoardMetadata();
	}, [selectedBoard]);

	function persistSelection(boardId = selectedBoard, listId = selectedList) {
		if (!boardId || !listId) return;
		saveTrelloSelection(boardId, listId);
	}

	function prepareCanvas() {
		const canvas = canvasRef.current;
		const image = imageRef.current;
		if (!canvas || !image || !screenshot) return;

		const width = image.naturalWidth || image.clientWidth;
		const height = image.naturalHeight || image.clientHeight;
		canvas.width = Math.max(1, Math.round(width));
		canvas.height = Math.max(1, Math.round(height));
		const nextCanvasSize = { width: canvas.width, height: canvas.height };
		setCanvasSize(nextCanvasSize);
		if (isAnnotating)
			setCropRect(
				(current) => current ?? getFullCropRect(nextCanvasSize),
			);

		const context = canvas.getContext("2d");
		if (!context) return;

		context.clearRect(0, 0, canvas.width, canvas.height);
		context.imageSmoothingEnabled = false;
		context.drawImage(image, 0, 0, canvas.width, canvas.height);
		context.lineCap = "round";
		context.lineJoin = "round";
		context.lineWidth = Math.max(8, Math.round(canvas.width * 0.006));
		context.strokeStyle = "#fb2c36";
	}

	function handleImageLoad() {
		prepareCanvas();
	}

	function handleStartEditing(event: React.PointerEvent<HTMLCanvasElement>) {
		if (!isAnnotating) return;
		event.preventDefault();
		event.currentTarget.setPointerCapture(event.pointerId);
		const point = getCanvasPoint(event);

		const canvas = canvasRef.current;
		if (!canvas) return;
		const currentRect = cropRect ?? getFullCropRect(canvas);
		const nearestCorner = getNearestCropCorner(point, currentRect, canvas);

		if (nearestCorner) {
			commitTextDraft();
			editActionRef.current = "crop";
			cropStartRef.current = point;
			cropCornerRef.current = nearestCorner;
			cropAnchorRef.current = getOppositeCorner(
				nearestCorner,
				currentRect,
			);
			setIsDrawing(true);
			setCropRect(currentRect);
			return;
		}

		if (!isPointInsideCropRect(point, currentRect)) return;

		if (isTextMode) {
			const previousDraft = textDraft;
			if (previousDraft) {
				commitTextDraft(previousDraft);
				setTextDraft(null);
			}
			window.setTimeout(
				() => setTextDraft({ x: point.x, y: point.y, value: "" }),
				0,
			);
			setEditorCursor("text");
			return;
		}

		editActionRef.current = "draw";
		setIsDrawing(true);
		lastPointRef.current = point;
	}

	function handleEditMove(event: React.PointerEvent<HTMLCanvasElement>) {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const currentPoint = getCanvasPoint(event);

		if (!isDrawing) {
			const currentRect = cropRect ?? getFullCropRect(canvas);
			const nearestCorner = getNearestCropCorner(
				currentPoint,
				currentRect,
				canvas,
			);
			setEditorCursor(
				getCursorForCropCorner(nearestCorner) === "crosshair" &&
					isTextMode
					? "text"
					: getCursorForCropCorner(nearestCorner),
			);
			return;
		}

		if (!isAnnotating) return;
		event.preventDefault();

		if (editActionRef.current === "crop") {
			const anchor = cropAnchorRef.current ?? cropStartRef.current;
			if (!anchor) return;
			setCropRect(normalizeCropRect(anchor, currentPoint, canvas));
			return;
		}

		if (editActionRef.current !== "draw") return;

		const context = canvas.getContext("2d");
		const previousPoint = lastPointRef.current;
		if (!context || !previousPoint) return;

		context.save();
		if (cropRect) {
			context.beginPath();
			context.rect(
				cropRect.x,
				cropRect.y,
				cropRect.width,
				cropRect.height,
			);
			context.clip();
		}
		context.beginPath();
		context.moveTo(previousPoint.x, previousPoint.y);
		context.lineTo(currentPoint.x, currentPoint.y);
		context.stroke();
		context.restore();
		lastPointRef.current = currentPoint;
	}

	function handleStopEditing(event?: React.PointerEvent<HTMLCanvasElement>) {
		if (event?.currentTarget.hasPointerCapture(event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		setIsDrawing(false);
		lastPointRef.current = null;
		cropStartRef.current = null;
		cropAnchorRef.current = null;
		cropCornerRef.current = null;
		editActionRef.current = null;
		setEditorCursor(isTextMode ? "text" : "crosshair");
	}

	function commitTextDraft(draftToCommit = textDraft) {
		const canvas = canvasRef.current;
		const draft = draftToCommit;
		if (!canvas || !draft) return;

		const value = draft.value.trim();
		if (draft === textDraft) setTextDraft(null);
		if (!value) return;

		const context = canvas.getContext("2d");
		if (!context) return;

		const fontSize = Math.max(24, Math.round(canvas.width * 0.024));
		const lineHeight = Math.round(fontSize * 1.28);
		const lines = value.split("\n");

		context.save();
		context.font = `800 ${fontSize}px Inter, Arial, sans-serif`;
		context.textBaseline = "top";
		context.fillStyle = "#fb2c36";
		if (cropRect) {
			context.beginPath();
			context.rect(
				cropRect.x,
				cropRect.y,
				cropRect.width,
				cropRect.height,
			);
			context.clip();
		}
		lines.forEach((line, index) =>
			context.fillText(line, draft.x, draft.y + index * lineHeight),
		);
		context.restore();
	}

	function applyAnnotation() {
		commitTextDraft();
		const canvas = canvasRef.current;
		if (!canvas) return;

		if (cropRect && cropRect.width > 8 && cropRect.height > 8) {
			const output = document.createElement("canvas");
			output.width = Math.round(cropRect.width);
			output.height = Math.round(cropRect.height);
			const context = output.getContext("2d");
			if (!context) return;
			context.drawImage(
				canvas,
				cropRect.x,
				cropRect.y,
				cropRect.width,
				cropRect.height,
				0,
				0,
				output.width,
				output.height,
			);
			setScreenshot(output.toDataURL("image/png"));
		} else {
			setScreenshot(canvas.toDataURL("image/png"));
		}

		setCropRect(null);
		setIsAnnotating(false);
	}

	function clearAnnotation() {
		setTextDraft(null);
		setCropRect(null);
		prepareCanvas();
	}

	function toggleAnnotation() {
		if (!screenshot) return;
		setIsAnnotating((current) => {
			const next = !current;
			if (next) {
				window.setTimeout(() => {
					const canvas = canvasRef.current;
					if (canvas) setCropRect(getFullCropRect(canvas));
				}, 0);
			}
			return next;
		});
		window.setTimeout(prepareCanvas, 0);
	}

	useEffect(() => {
		if (status?.type !== "success") return undefined;

		const timeoutId = window.setTimeout(() => {
			setStatus(null);
		}, 10000);

		return () => window.clearTimeout(timeoutId);
	}, [status]);

	async function handleConnectTrello() {
		try {
			setConnectingTrello(true);
			setStatus(null);
			const response = await sendRuntimeMessage<TrelloMember>({
				type: "TRELLO_CONNECT",
			});
			if (!response.ok || !response.data)
				throw new Error(response.error || "Could not connect Trello.");

			setTrelloMember(response.data);
			setStatus({
				type: "success",
				message: `Connected Trello as ${getDisplayName(response.data)}.`,
			});

			const boardsResponse = await sendRuntimeMessage<TrelloBoard[]>({
				type: "TRELLO_GET_BOARDS",
			});
			if (!boardsResponse.ok || !boardsResponse.data)
				throw new Error(
					boardsResponse.error || "Could not load Trello boards.",
				);
			setBoards(boardsResponse.data);
			setSelectedBoard(boardsResponse.data[0]?.id ?? "");
		} catch (error) {
			setStatus({
				type: "error",
				message:
					error instanceof Error
						? error.message
						: "Could not connect Trello.",
			});
		} finally {
			setConnectingTrello(false);
		}
	}

	async function handleDisconnectTrello() {
		await sendRuntimeMessage({ type: "TRELLO_DISCONNECT" });
		setTrelloMember(null);
		setBoards([]);
		setLists([]);
		setSelectedBoard("");
		setSelectedList("");
		setStatus({ type: "success", message: "Trello account disconnected." });
	}

	async function handleCopyLink() {
		if (!status?.link) return;

		try {
			await navigator.clipboard.writeText(status.link);
			setCopiedLink(true);
			window.setTimeout(() => setCopiedLink(false), 1600);
		} catch {
			setStatus({
				type: "error",
				message: "Could not copy Trello card link.",
			});
		}
	}

	function addReportHistoryItem(url: string) {
		const boardName =
			boards.find((board) => board.id === selectedBoard)?.name ||
			"Unknown board";
		const listName =
			lists.find((list) => list.id === selectedList)?.name ||
			"Unknown list";
		const item: ReportHistoryItem = {
			id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
			title: trelloTitle,
			detail: bugDetails.trim(),
			boardName,
			listName,
			url,
			createdAt: new Date().toISOString(),
		};

		setReportHistory((current) => {
			const next = [item, ...current].slice(0, MAX_REPORT_HISTORY_ITEMS);
			saveReportHistory(next);
			return next;
		});
	}

	function toggleHistory() {
		setShowHistory((current) => {
			const next = !current;
			if (next) setIsAnnotating(false);
			return next;
		});
	}

	async function handleStartRecording() {
		try {
			setRecordingBusy(true);
			setStatus(null);
			setRecordedVideo(null);
			setRecordingMinimized(true);
			await new Promise<void>((resolve) =>
				window.requestAnimationFrame(() => resolve()),
			);
			const response = await sendRuntimeMessage<{ startedAt: number }>({
				type: "START_SCREEN_RECORDING",
			});
			if (!response.ok || !response.data)
				throw new Error(
					response.error || "Could not start screen recording.",
				);
			recordingStartedAtRef.current = response.data.startedAt;
			setRecordingSeconds(0);
			setRecording(true);
		} catch (error) {
			setRecordingMinimized(false);
			setStatus({
				type: "error",
				message:
					error instanceof Error
						? error.message
						: "Could not start screen recording.",
			});
		} finally {
			setRecordingBusy(false);
		}
	}

	async function handleStopRecording() {
		try {
			setRecordingBusy(true);
			const response = await sendRuntimeMessage<RecordedVideoPayload>({
				type: "STOP_SCREEN_RECORDING",
			});
			if (!response.ok || !response.data)
				throw new Error(
					response.error || "Could not stop screen recording.",
				);
			setRecordedVideo(response.data);
			setStatus({
				type: "success",
				message: `Recording saved: ${response.data.filename} (${formatBytes(response.data.size)}). It will be attached to the Trello card.`,
			});
		} catch (error) {
			setStatus({
				type: "error",
				message:
					error instanceof Error
						? error.message
						: "Could not stop screen recording.",
			});
		} finally {
			recordingStartedAtRef.current = null;
			setRecording(false);
			setRecordingMinimized(false);
			setRecordingBusy(false);
		}
	}

	async function handleSubmit() {
		if (!title.trim()) {
			setStatus({ type: "error", message: "Please enter a bug title." });
			return;
		}
		if (!selectedList) {
			setStatus({
				type: "error",
				message: "Please select a Trello list.",
			});
			return;
		}

		try {
			setSubmitting(true);
			setStatus(null);
			await persistSelection();

			const cardResponse = await sendRuntimeMessage<TrelloCard>({
				type: "TRELLO_CREATE_CARD",
				payload: {
					listId: selectedList,
					title: trelloTitle,
					description,
					idLabels: selectedLabels,
					idMembers: selectedMembers,
				},
			});
			if (!cardResponse.ok || !cardResponse.data)
				throw new Error(
					cardResponse.error || "Could not create Trello card.",
				);

			if (screenshot && attachScreenshot) {
				const attachResponse = await sendRuntimeMessage({
					type: "TRELLO_ATTACH_SCREENSHOT",
					payload: {
						cardId: cardResponse.data.id,
						base64Image: screenshot,
						filename: `bug-${Date.now()}.png`,
					},
				});
				if (!attachResponse.ok)
					throw new Error(
						attachResponse.error ||
							"Card created, but screenshot upload failed.",
					);
			}

			if (recordedVideo) {
				const videoResponse = await sendRuntimeMessage({
					type: "TRELLO_ATTACH_VIDEO",
					payload: {
						cardId: cardResponse.data.id,
						video: recordedVideo,
					},
				});
				if (!videoResponse.ok)
					throw new Error(
						videoResponse.error ||
							"Card created, but video upload failed. The file may be too large for Trello.",
					);
			}

			const cardLink =
				cardResponse.data.shortUrl || cardResponse.data.url;
			if (cardLink) addReportHistoryItem(cardLink);
			setStatus({
				type: "success",
				message: cardLink
					? "Bug report sent. Copy the Trello link below."
					: "Bug report sent successfully.",
				link: cardLink,
			});
		} catch (error) {
			setStatus({
				type: "error",
				message:
					error instanceof Error
						? error.message
						: "Submission failed.",
			});
		} finally {
			setSubmitting(false);
		}
	}

	if (recordingMinimized) {
		return (
			<button
				type='button'
				className='br-fixed br-bottom-5 br-right-5 br-z-[2147483647] br-flex br-items-center br-gap-3 br-rounded-full br-border br-border-white/80 br-bg-white/82 br-py-2 br-pl-2 br-pr-4 br-font-sans br-text-slate-950 br-shadow-[0_18px_48px_rgba(15,23,42,0.22)] br-backdrop-blur-2xl br-ring-1 br-ring-slate-950/10 br-transition hover:br-scale-[1.03] hover:br-bg-white/92'
				onClick={() => setRecordingMinimized(false)}
				aria-label='Open bug reporter while recording'
				title='Open bug reporter'>
				<span className='br-grid br-h-9 br-w-9 br-place-items-center br-rounded-full br-bg-rose-500 br-shadow-lg br-shadow-rose-500/30 br-animate-pulse'>
					<Video size={17} />
				</span>
				<span className='br-flex br-flex-col br-items-start br-leading-none'>
					<span className='br-text-[10px] br-font-black br-uppercase br-tracking-[0.18em] br-text-rose-600'>
						Recording
					</span>
					<span className='br-mt-1 br-font-mono br-text-sm br-font-black br-text-slate-950'>
						{formatDuration(recordingSeconds)}
					</span>
				</span>
			</button>
		);
	}

	return (
		<div
			className='br-fixed br-inset-0 br-z-[2147483647] br-font-sans br-text-slate-900 br-theme-root'
			data-br-theme={theme}>
			<div
				className='br-absolute br-inset-0 br-bg-slate-950/30 '
				onClick={onClose}
			/>

			{showHistory && !isAnnotating && (
				<aside className='br-absolute br-bottom-4 br-right-[calc(min(520px,calc(100vw-32px))+32px)] br-top-4 br-flex br-w-[min(520px,calc(100vw-560px))] br-min-w-[360px] br-flex-col br-overflow-hidden br-rounded-[28px] br-border br-border-slate-200 br-bg-white br-shadow-2xl br-animate-[slideIn_.28s_ease-out]'>
					<div className='br-flex br-items-center br-justify-between br-border-b br-border-slate-100 br-bg-white br-p-4'>
						<div>
							<p className='br-text-xs br-font-semibold br-uppercase br-tracking-[0.18em] br-text-slate-500'>
								Report history
							</p>
							<h2 className='br-mt-1 br-text-lg br-font-black br-text-slate-950'>
								Sent Trello cards
							</h2>
							<p className='br-mt-1 br-text-xs br-font-semibold br-text-slate-500'>
								Only successful reports with links are saved
								locally.
							</p>
						</div>
						<button
							type='button'
							className='br-rounded-full br-border br-border-slate-200 br-bg-slate-50 br-p-2 br-text-slate-700 br-shadow-sm br-transition hover:br-bg-white'
							onClick={() => setShowHistory(false)}
							aria-label='Close report history'>
							<X size={18} />
						</button>
					</div>
					<div className='br-min-h-0 br-flex-1 br-overflow-y-auto br-p-4'>
						{reportHistory.length ? (
							<div className='br-space-y-3'>
								{reportHistory.map((item) => (
									<article
										key={item.id}
										className='br-rounded-2xl br-border br-border-slate-100 br-bg-white br-p-4 br-shadow-sm'>
										<div className='br-flex br-items-start br-justify-between br-gap-3'>
											<div className='br-min-w-0'>
												<h3 className='br-truncate br-text-sm br-font-black br-text-slate-950'>
													{item.title}
												</h3>
												<p className='br-mt-1 br-text-[11px] br-font-bold br-uppercase br-tracking-[0.14em] br-text-slate-500'>
													{item.boardName} ·{" "}
													{item.listName}
												</p>
											</div>
											<a
												className='br-grid br-h-9 br-w-9 br-shrink-0 br-place-items-center br-rounded-xl br-bg-slate-900 br-text-white br-shadow-sm br-transition hover:br-bg-slate-800'
												href={item.url}
												target='_blank'
												rel='noreferrer'
												aria-label='Open Trello card'>
												<ExternalLink size={15} />
											</a>
										</div>
										{item.detail && (
											<p className='br-mt-3 br-line-clamp-3 br-text-xs br-leading-5 br-text-slate-600'>
												{item.detail}
											</p>
										)}
										<a
											className='br-mt-3 br-block br-truncate br-rounded-xl br-bg-slate-50 br-px-3 br-py-2 br-text-xs br-font-semibold br-text-slate-700 hover:br-underline'
											href={item.url}
											target='_blank'
											rel='noreferrer'>
											{item.url}
										</a>
									</article>
								))}
							</div>
						) : (
							<div className='br-flex br-h-full br-flex-col br-items-center br-justify-center br-rounded-2xl br-border br-border-dashed br-border-slate-200 br-bg-slate-50 br-p-8 br-text-center br-text-slate-500'>
								<History
									className='br-mb-3 br-text-slate-400'
									size={36}
								/>
								<p className='br-text-sm br-font-black br-text-slate-800'>
									No successful reports yet
								</p>
								<p className='br-mt-1 br-text-xs'>
									After a Trello card is created successfully,
									its link will appear here.
								</p>
							</div>
						)}
					</div>
				</aside>
			)}

			{isAnnotating && screenshot && (
				<div className='br-absolute br-bottom-4 br-left-4 br-top-4 br-right-[calc(min(520px,calc(100vw-32px))+32px)] br-flex br-flex-col br-overflow-hidden br-rounded-[28px] br-border br-border-slate-200 br-bg-white br-shadow-2xl br-animate-[slideIn_.28s_ease-out]'>
					<div className='br-flex br-items-center br-justify-between br-border-b br-border-slate-100 br-bg-white br-p-4'>
						<div>
							<p className='br-text-xs br-font-semibold br-uppercase br-tracking-[0.18em] br-text-slate-500'>
								Screenshot Editor
							</p>
							<h2 className='br-mt-1 br-text-lg br-font-black br-text-slate-950'>
								Crop and draw on screenshot
							</h2>
							<p className='br-mt-1 br-text-xs br-font-semibold br-text-slate-500'>
								Drag crop corners to resize. Drag inside the
								crop area to draw, or add text labels.
							</p>
						</div>
						<div className='br-flex br-gap-2'>
							<button
								type='button'
								className={`br-inline-flex br-items-center br-gap-2 br-rounded-xl br-px-3 br-py-2 br-text-xs br-font-bold br-shadow-sm br-transition ${isTextMode ? "br-bg-slate-900 br-text-white hover:br-bg-slate-800" : "br-border br-border-slate-200 br-bg-white br-text-slate-700 hover:br-bg-slate-50"}`}
								onClick={() =>
									setIsTextMode((current) => !current)
								}>
								<Type size={15} /> Text
							</button>
							<button
								type='button'
								className='br-inline-flex br-items-center br-gap-2 br-rounded-xl br-bg-slate-900 br-px-3 br-py-2 br-text-xs br-font-bold br-text-white br-shadow-sm br-transition hover:br-bg-slate-800'
								onClick={applyAnnotation}>
								<CheckCircle2 size={15} /> Apply
							</button>
							<button
								type='button'
								className='br-inline-flex br-items-center br-gap-2 br-rounded-xl br-border br-border-slate-200 br-bg-white br-px-3 br-py-2 br-text-xs br-font-bold br-text-slate-700 br-shadow-sm br-transition hover:br-bg-slate-50'
								onClick={clearAnnotation}>
								<Eraser size={15} /> Reset
							</button>
							<button
								type='button'
								className='br-inline-flex br-items-center br-gap-2 br-rounded-xl br-border br-border-slate-200 br-bg-white br-px-3 br-py-2 br-text-xs br-font-bold br-text-slate-700 br-shadow-sm br-transition hover:br-bg-slate-50'
								onClick={() => setIsAnnotating(false)}>
								<X size={15} /> Close
							</button>
						</div>
					</div>
					<div className='br-min-h-0 br-flex-1 br-p-4'>
						<div className='br-flex br-h-full br-w-full br-items-center br-justify-center br-overflow-hidden br-rounded-3xl br-border br-border-slate-100 br-bg-slate-100 br-p-3'>
							<div className='br-relative br-flex br-max-h-full br-max-w-full br-items-center br-justify-center'>
								<img
									ref={imageRef}
									src={screenshot}
									alt='Large screenshot annotation canvas'
									className='br-block br-h-auto br-max-h-full br-w-auto br-max-w-full br-object-contain'
									onLoad={handleImageLoad}
								/>
								<canvas
									ref={canvasRef}
									className='br-absolute br-inset-0 br-h-full br-w-full br-touch-none'
									style={{ cursor: editorCursor }}
									onPointerDown={handleStartEditing}
									onPointerMove={handleEditMove}
									onPointerUp={handleStopEditing}
									onPointerCancel={handleStopEditing}
									onPointerLeave={handleStopEditing}
								/>
								{cropRect &&
									cropRect.width > 2 &&
									cropRect.height > 2 && (
										<div
											className='br-pointer-events-none br-absolute br-border-2 br-border-dashed br-border-slate-700 br-bg-slate-900/5 br-shadow-[0_0_0_9999px_rgba(15,23,42,0.24)]'
											style={getCropStyle(
												cropRect,
												canvasSize,
											)}>
											<div className='br-absolute -br-left-2 -br-top-2 br-h-4 br-w-4 br-rounded-full br-border-2 br-border-white br-bg-slate-900 br-shadow-md' />
											<div className='br-absolute -br-right-2 -br-top-2 br-h-4 br-w-4 br-rounded-full br-border-2 br-border-white br-bg-slate-900 br-shadow-md' />
											<div className='br-absolute -br-bottom-2 -br-left-2 br-h-4 br-w-4 br-rounded-full br-border-2 br-border-white br-bg-slate-900 br-shadow-md' />
											<div className='br-absolute -br-bottom-2 -br-right-2 br-h-4 br-w-4 br-rounded-full br-border-2 br-border-white br-bg-slate-900 br-shadow-md' />
											<div className='br-absolute -br-top-8 br-left-0 br-rounded-lg br-bg-slate-900 br-px-2 br-py-1 br-text-[11px] br-font-black br-text-white br-shadow-sm'>
												Drag corners to crop
											</div>
										</div>
									)}
								{textDraft && (
									<textarea
										autoFocus
										className='br-absolute br-z-10 br-min-h-8 br-w-56 br-resize-none br-border-0 br-bg-transparent br-p-0 br-text-sm br-font-extrabold br-text-red-500 br-shadow-none br-outline-none'
										style={getTextDraftStyle(
											textDraft,
											canvasSize,
										)}
										value={textDraft.value}
										placeholder='Type label...'
										onChange={(event) =>
											setTextDraft((current) =>
												current
													? {
															...current,
															value: event.target
																.value,
														}
													: current,
											)
										}
										onKeyDown={(event) => {
											if (
												(event.metaKey ||
													event.ctrlKey) &&
												event.key === "Enter"
											) {
												event.preventDefault();
												commitTextDraft();
											}
											if (event.key === "Escape") {
												event.preventDefault();
												setTextDraft(null);
											}
										}}
									/>
								)}
							</div>
						</div>
					</div>
				</div>
			)}

			<section className='br-absolute br-right-4 br-top-4 br-bottom-4 br-flex br-w-[min(520px,calc(100vw-32px))] br-flex-col br-overflow-hidden br-rounded-[32px] br-border br-border-slate-200 br-bg-white br-shadow-2xl'>
				<div className='br-flex br-items-center br-justify-between br-border-b br-border-slate-100 br-bg-white br-p-5'>
					<div>
						<p className='br-text-xs br-font-semibold br-uppercase br-tracking-[0.25em] br-text-indigo-600'>
							QC Toolkit
						</p>
						<h1 className='br-mt-1 br-text-2xl br-font-black br-text-slate-950'>
							One-Click Bug Reporter
						</h1>
					</div>
					<div className='br-flex br-items-center br-gap-2'>
						<button
							type='button'
							className='br-rounded-full br-border br-border-slate-200 br-bg-slate-50 br-p-2 br-text-slate-700 br-shadow-sm br-transition hover:br-bg-white'
							onClick={toggleTheme}
							aria-label={
								isDarkMode
									? "Switch to light mode"
									: "Switch to dark mode"
							}
							title={isDarkMode ? "Light mode" : "Dark mode"}>
							{isDarkMode ? (
								<Sun size={20} />
							) : (
								<Moon size={20} />
							)}
						</button>
						<button
							className='br-rounded-full br-border br-border-slate-200 br-bg-slate-50 br-p-2 br-text-slate-700 br-shadow-sm br-transition hover:br-bg-white'
							onClick={onClose}
							aria-label='Close bug reporter'>
							<X size={20} />
						</button>
					</div>
				</div>

				<div className='br-min-h-0 br-flex-1 br-overflow-y-auto br-p-5 br-pb-32'>
					{loading ? (
						<div className='br-flex br-h-96 br-flex-col br-items-center br-justify-center br-gap-3 br-text-indigo-600'>
							<Loader2 className='br-animate-spin' size={36} />
							Preparing screenshot and Trello boards...
						</div>
					) : (
						<div className='br-space-y-5'>
							<div className='br-overflow-hidden br-rounded-3xl br-border br-border-slate-300 br-bg-slate-100 br-shadow-sm'>
								{screenshot ? (
									<div className='br-p-3'>
										{isAnnotating ? (
											<div className='br-rounded-2xl br-border br-border-rose-100 br-bg-rose-50 br-p-5 br-text-sm br-text-rose-700'>
												Screenshot editor is open on the
												large canvas to the left. Drag
												crop corners to resize; drag
												inside the selected area to
												draw.
											</div>
										) : (
											<div className='br-relative br-mx-auto br-w-fit br-max-w-full br-overflow-hidden br-rounded-2xl br-border br-border-slate-300 br-bg-white br-shadow-sm'>
												<img
													ref={imageRef}
													src={screenshot}
													alt='Current tab screenshot preview'
													className='br-block br-max-h-64 br-max-w-full br-object-contain'
													onLoad={handleImageLoad}
												/>
												<canvas
													ref={canvasRef}
													className='br-pointer-events-none br-absolute br-inset-0 br-h-full br-w-full br-touch-none br-opacity-0'
												/>
											</div>
										)}
										<div className='br-mt-3 br-flex br-flex-wrap br-items-center br-justify-between br-gap-2'>
											<div className='br-flex br-flex-wrap br-gap-2'>
												<button
													type='button'
													className={`br-inline-flex br-items-center br-gap-2 br-rounded-xl br-px-3 br-py-2 br-text-xs br-font-black br-shadow-sm br-transition ${isAnnotating ? "br-bg-rose-500 br-text-white" : "br-border br-border-slate-300 br-bg-white br-text-slate-800 hover:br-bg-slate-50"}`}
													onClick={toggleAnnotation}>
													<PenLine size={15} />{" "}
													{isAnnotating
														? "Close editor"
														: "Crop / draw screenshot"}
												</button>
											</div>
											<button
												type='button'
												className={`br-inline-flex br-items-center br-gap-2 br-rounded-full br-border br-py-1.5 br-pl-2 br-pr-3 br-text-xs br-font-black br-shadow-sm br-transition ${attachScreenshot ? "br-border-emerald-300 br-bg-emerald-50 br-text-emerald-800" : "br-border-slate-300 br-bg-white br-text-slate-600 hover:br-bg-slate-50"}`}
												onClick={() =>
													setAttachScreenshot(
														(current) => !current,
													)
												}
												aria-pressed={attachScreenshot}
												title={
													attachScreenshot
														? "Screenshot will be uploaded to Trello"
														: "Screenshot will only be shown here and will not be uploaded"
												}>
												<span
													className={`br-relative br-h-5 br-w-9 br-rounded-full br-transition ${attachScreenshot ? "br-bg-emerald-600" : "br-bg-slate-400"}`}>
													<span
														className={`br-absolute br-top-0.5 br-h-4 br-w-4 br-rounded-full br-bg-white br-shadow-sm br-transition ${attachScreenshot ? "br-left-[18px]" : "br-left-0.5"}`}
													/>
												</span>
												Upload screenshot
											</button>
										</div>
									</div>
								) : (
									<div className='br-p-8 br-text-center br-text-slate-500'>
										<Camera className='br-mx-auto br-mb-2' />{" "}
										No screenshot available
									</div>
								)}
							</div>
							<div className='br-rounded-3xl br-border br-border-slate-100 br-bg-white br-p-4 br-shadow-sm'>
								<div className='br-flex br-flex-col br-gap-3 sm:br-flex-row sm:br-items-center sm:br-justify-between'>
									<div className='br-flex br-min-w-0 br-items-center br-gap-3'>
										<div
											className={`br-grid br-h-11 br-w-11 br-shrink-0 br-place-items-center br-rounded-2xl ${recording ? "br-bg-rose-500 br-text-white br-animate-pulse" : "br-bg-slate-900 br-text-white"}`}>
											<Video size={20} />
										</div>
										<div>
											<p className='br-text-sm br-font-black br-text-slate-900'>
												Screen recording
											</p>
											<p className='br-text-xs br-text-slate-500'>
												{recording
													? `Recording... ${formatDuration(recordingSeconds)}`
													: recordedVideo
														? `${recordedVideo.filename} · ${formatBytes(recordedVideo.size)}`
														: "Record a 720p WebM video and attach it to the Trello card."}
											</p>
										</div>
									</div>
									{recording ? (
										<button
											type='button'
											className='br-inline-flex br-w-full br-shrink-0 br-items-center br-justify-center br-gap-2 br-rounded-xl br-bg-rose-500 br-px-4 br-py-2 br-text-xs br-font-black br-text-white br-shadow-sm br-transition hover:br-bg-rose-400 disabled:br-opacity-60 sm:br-w-auto'
											onClick={handleStopRecording}
											disabled={recordingBusy}>
											{recordingBusy ? (
												<Loader2
													className='br-animate-spin'
													size={15}
												/>
											) : (
												<Square size={15} />
											)}{" "}
											Stop Recording
										</button>
									) : (
										<button
											type='button'
											className='br-inline-flex br-w-full br-shrink-0 br-items-center br-justify-center br-gap-2 br-rounded-xl br-border br-border-slate-200 br-bg-white br-px-4 br-py-2 br-text-xs br-font-black br-text-slate-700 br-shadow-sm br-transition hover:br-bg-slate-50 disabled:br-opacity-60 sm:br-w-auto'
											onClick={handleStartRecording}
											disabled={
												recordingBusy || submitting
											}>
											{recordingBusy ? (
												<Loader2
													className='br-animate-spin'
													size={15}
												/>
											) : (
												<Video size={15} />
											)}{" "}
											{recordedVideo
												? "Record again"
												: "Record screen"}
										</button>
									)}
								</div>
								{recordedVideo && !recording && (
									<div className='br-mt-3 br-flex br-items-center br-justify-between br-gap-2 br-rounded-2xl br-bg-slate-50 br-px-3 br-py-2 br-text-xs br-font-semibold br-text-slate-600'>
										<span>
											Video ready:{" "}
											{formatDuration(
												Math.round(
													recordedVideo.durationMs /
														1000,
												),
											)}
										</span>
										<button
											type='button'
											className='br-font-black br-text-rose-500 hover:br-text-rose-400'
											onClick={() =>
												setRecordedVideo(null)
											}>
											Remove
										</button>
									</div>
								)}
							</div>

							<div
								className={`br-rounded-3xl br-border br-p-4 br-shadow-sm ${trelloMember ? "br-border-emerald-200 br-bg-emerald-50" : "br-border-indigo-200 br-bg-indigo-50"}`}>
								<div className='br-flex br-flex-col br-gap-3 sm:br-flex-row sm:br-items-center sm:br-justify-between'>
									<div className='br-flex br-min-w-0 br-items-center br-gap-3'>
										<div
											className={`br-grid br-h-11 br-w-11 br-shrink-0 br-place-items-center br-rounded-2xl ${trelloMember ? "br-bg-emerald-400 br-text-slate-950" : "br-bg-indigo-500 br-text-white"}`}>
											{connectingTrello ? (
												<Loader2
													className='br-animate-spin'
													size={20}
												/>
											) : (
												<UserCheck size={20} />
											)}
										</div>
										<div className='br-min-w-0'>
											<p className='br-truncate br-text-sm br-font-black br-text-slate-900'>
												{trelloMember
													? `Connected: ${getDisplayName(trelloMember)}`
													: "Connect Trello"}
											</p>
											<p className='br-truncate br-text-xs br-text-slate-500'>
												{trelloMember
													? `@${trelloMember.username}`
													: "Authorize your own Trello account so cards are created by you."}
											</p>
										</div>
									</div>
									{trelloMember ? (
										<button
											type='button'
											className='br-inline-flex br-w-full br-shrink-0 br-items-center br-justify-center br-gap-2 br-rounded-xl br-border br-border-slate-200 br-bg-white br-px-4 br-py-2 br-text-xs br-font-bold br-text-slate-700 br-transition hover:br-bg-slate-50 sm:br-w-auto'
											onClick={handleDisconnectTrello}>
											<LogOut size={15} /> Disconnect
										</button>
									) : (
										<button
											type='button'
											className='br-inline-flex br-w-full br-shrink-0 br-items-center br-justify-center br-rounded-xl br-bg-slate-900 br-px-4 br-py-2 br-text-sm br-font-bold br-text-white br-shadow-sm br-transition hover:br-bg-slate-800 disabled:br-cursor-not-allowed disabled:br-opacity-60 sm:br-w-auto'
											onClick={handleConnectTrello}
											disabled={connectingTrello}>
											{connectingTrello
												? "Connecting..."
												: "Connect Trello"}
										</button>
									)}
								</div>
							</div>

							<label className='br-block'>
								<span className='br-mb-2 br-block br-text-sm br-font-semibold br-text-slate-700'>
									Bug title
								</span>
								<input
									className='br-w-full br-rounded-2xl br-border br-border-slate-200 br-bg-white br-px-4 br-py-3 br-text-slate-900 br-shadow-sm br-outline-none br-ring-indigo-400/30 br-transition focus:br-ring-4'
									value={title}
									onChange={(event) =>
										setTitle(event.target.value)
									}
									placeholder='Example: Checkout button returns 500 error'
								/>
							</label>

							<label className='br-block'>
								<span className='br-mb-2 br-block br-text-sm br-font-semibold br-text-slate-700'>
									Bug details
								</span>
								<textarea
									className='br-min-h-36 br-w-full br-resize-y br-rounded-2xl br-border br-border-slate-200 br-bg-white br-px-4 br-py-3 br-text-sm br-leading-6 br-text-slate-900 br-shadow-sm br-outline-none br-ring-indigo-400/30 br-transition focus:br-ring-4'
									value={bugDetails}
									onChange={(event) =>
										setBugDetails(event.target.value)
									}
									placeholder='Describe steps to reproduce, expected result, actual result, affected account, test data, or any notes for developers...'
								/>
							</label>

							<div className='br-grid br-grid-cols-1 br-gap-4 sm:br-grid-cols-2'>
								<label className='br-block'>
									<span className='br-mb-2 br-block br-text-sm br-font-semibold br-text-slate-700'>
										Trello Board
									</span>
									<select
										className='br-w-full br-rounded-2xl br-border br-border-slate-200 br-bg-white br-px-4 br-py-3 br-text-slate-900 br-shadow-sm br-outline-none br-ring-indigo-400/30 focus:br-ring-4'
										value={selectedBoard}
										onChange={(event) => {
											const nextBoard = event.target.value;
											setSelectedBoard(nextBoard);
											if (nextBoard !== selectedBoard) setSelectedList("");
										}}>
										{boards.map((board) => (
											<option
												key={board.id}
												value={board.id}>
												{board.name}
											</option>
										))}
									</select>
								</label>
								<label className='br-block'>
									<span className='br-mb-2 br-block br-text-sm br-font-semibold br-text-slate-700'>
										Trello List
									</span>
									<select
										className='br-w-full br-rounded-2xl br-border br-border-slate-200 br-bg-white br-px-4 br-py-3 br-text-slate-900 br-shadow-sm br-outline-none br-ring-indigo-400/30 focus:br-ring-4'
										value={selectedList}
										onChange={(event) => {
											const nextList = event.target.value;
											setSelectedList(nextList);
											persistSelection(selectedBoard, nextList);
										}}>
										{lists.map((list) => (
											<option
												key={list.id}
												value={list.id}>
												{list.name}
											</option>
										))}
									</select>
								</label>
							</div>

							<div className='br-rounded-3xl br-border br-border-slate-200 br-bg-white br-p-4 br-shadow-sm'>
								<div className='br-flex br-items-start br-justify-between br-gap-3'>
									<div>
										<p className='br-text-sm br-font-black br-text-slate-900'>
											Bug labels
										</p>
										<p className='br-mt-1 br-text-xs br-text-slate-500'>
											Pick Severity or bug type labels
											from this board. Selected labels are
											attached to the Trello card
											immediately.
										</p>
									</div>
									{selectedLabels.length > 0 && (
										<button
											type='button'
											className='br-rounded-full br-border br-border-slate-200 br-bg-slate-50 br-px-3 br-py-1 br-text-xs br-font-bold br-text-slate-600 br-transition hover:br-bg-slate-100'
											onClick={() =>
												setSelectedLabels([])
											}>
											Clear
										</button>
									)}
								</div>
								{labels.length > 0 ? (
									<div className='br-mt-3 br-flex br-flex-wrap br-gap-2'>
										{labels.map((label) => {
											const selected =
												selectedLabels.includes(
													label.id,
												);
											const labelName =
												label.name ||
												`${label.color ?? "Trello"} label`;
											return (
												<button
													type='button'
													key={label.id}
													className={`br-inline-flex br-items-center br-gap-2 br-rounded-full br-border br-px-3 br-py-2 br-text-xs br-font-black br-transition ${selected ? "br-border-slate-900 br-bg-slate-900 br-text-white" : "br-border-slate-300 br-bg-white br-text-slate-700 hover:br-bg-slate-900 hover:br-text-white"}`}
													onClick={() =>
														setSelectedLabels(
															(current) =>
																current.includes(
																	label.id,
																)
																	? current.filter(
																			(
																				id,
																			) =>
																				id !==
																				label.id,
																		)
																	: [
																			...current,
																			label.id,
																		],
														)
													}
													aria-pressed={selected}>
													<span
														className={`br-h-3 br-w-3 br-rounded-full br-border ${selected ? "br-border-white/70" : "br-border-slate-300"}`}
														style={{
															backgroundColor:
																getTrelloLabelColor(
																	label.color,
																),
														}}
													/>
													{labelName}
												</button>
											);
										})}
									</div>
								) : (
									<p className='br-mt-3 br-rounded-2xl br-border br-border-dashed br-border-slate-300 br-bg-slate-50 br-p-3 br-text-xs br-font-semibold br-text-slate-500'>
										No labels found on this board. Create
										labels in Trello to enable quick bug
										classification.
									</p>
								)}
							</div>

							<div className='br-rounded-3xl br-border br-border-slate-200 br-bg-white br-p-4 br-shadow-sm'>
								<div className='br-flex br-items-start br-justify-between br-gap-3'>
									<div>
										<p className='br-text-sm br-font-black br-text-slate-900'>
											Assign developer
										</p>
										<p className='br-mt-1 br-text-xs br-text-slate-500'>
											Select board members to receive
											Trello notifications as soon as this
											bug is submitted.
										</p>
									</div>
									{selectedMembers.length > 0 && (
										<button
											type='button'
											className='br-rounded-full br-border br-border-slate-200 br-bg-slate-50 br-px-3 br-py-1 br-text-xs br-font-bold br-text-slate-600 br-transition hover:br-bg-slate-100'
											onClick={() =>
												setSelectedMembers([])
											}>
											Clear
										</button>
									)}
								</div>
								{boardMembers.length > 0 ? (
									<div className='br-mt-3 br-grid br-grid-cols-1 br-gap-2 sm:br-grid-cols-2'>
										{boardMembers.map((member) => {
											const selected =
												selectedMembers.includes(
													member.id,
												);
											return (
												<button
													type='button'
													key={member.id}
													className={`br-flex br-items-center br-gap-3 br-rounded-2xl br-border br-p-2 br-text-left br-transition ${selected ? "br-border-slate-900 br-bg-slate-900 br-text-white" : "br-border-slate-300 br-bg-white br-text-slate-700 hover:br-bg-slate-900 hover:br-text-white"}`}
													onClick={() =>
														setSelectedMembers(
															(current) =>
																current.includes(
																	member.id,
																)
																	? current.filter(
																			(
																				id,
																			) =>
																				id !==
																				member.id,
																		)
																	: [
																			...current,
																			member.id,
																		],
														)
													}
													aria-pressed={selected}>
													<span
														className={`br-grid br-h-9 br-w-9 br-shrink-0 br-place-items-center br-rounded-full br-border ${selected ? "br-border-white/70 br-bg-white/15 br-text-white" : "br-border-slate-300 br-bg-slate-100 br-text-slate-600"}`}>
														<User size={18} />
													</span>
													<span className='br-min-w-0'>
														<span className='br-block br-truncate br-text-xs br-font-black'>
															{getDisplayName(
																member,
															)}
														</span>
														<span
															className={`br-block br-truncate br-text-[11px] ${selected ? "br-text-slate-200" : "br-text-slate-500"}`}>
															@{member.username}
														</span>
													</span>
												</button>
											);
										})}
									</div>
								) : (
									<p className='br-mt-3 br-rounded-2xl br-border br-border-dashed br-border-slate-300 br-bg-slate-50 br-p-3 br-text-xs br-font-semibold br-text-slate-500'>
										No board members found. Add developers
										to this Trello board to assign bugs
										directly.
									</p>
								)}
							</div>

							<div className='br-rounded-2xl br-bg-slate-800 br-p-4 br-shadow-sm'>
								<p className='br-text-sm br-font-bold br-text-white'>
									Diagnostics captured
								</p>
								<p className='br-mt-1 br-text-sm br-text-slate-400'>
									{diagnostics.logs.length} recent logs ·{" "}
									{diagnostics.environment.viewport} viewport
									· {diagnostics.environment.url}
								</p>
							</div>
						</div>
					)}
				</div>

				{!loading && (
					<div className='br-pointer-events-none br-absolute br-bottom-5 br-left-5 br-right-5 br-z-20 br-space-y-3'>
						{status && (
							<div
								className={`br-pointer-events-auto br-flex br-items-start br-gap-3 br-rounded-2xl br-border br-p-3 br-text-sm br-shadow-xl ${status.type === "success" ? "br-border-emerald-200 br-bg-emerald-50 br-text-emerald-800" : "br-border-rose-200 br-bg-rose-50 br-text-rose-800"}`}>
								<div
									className={`br-mt-0.5 br-grid br-h-7 br-w-7 br-shrink-0 br-place-items-center br-rounded-full ${status.type === "success" ? "br-bg-emerald-500 br-text-white" : "br-bg-rose-500 br-text-white"}`}>
									{status.type === "success" ? (
										<CheckCircle2 size={16} />
									) : (
										<AlertTriangle size={16} />
									)}
								</div>
								<div className='br-min-w-0 br-flex-1'>
									<p className='br-font-bold'>
										{status.message}
									</p>
									{status.link && (
										<div className='br-mt-2 br-flex br-items-center br-gap-2'>
											<a
												className='br-min-w-0 br-flex-1 br-truncate br-rounded-xl br-bg-white br-px-3 br-py-2 br-text-xs br-font-semibold br-text-emerald-700 br-underline-offset-2 hover:br-underline'
												href={status.link}
												target='_blank'
												rel='noreferrer'>
												{status.link}
											</a>
											<button
												type='button'
												className='br-grid br-h-9 br-w-9 br-shrink-0 br-place-items-center br-rounded-xl br-bg-emerald-600 br-text-white br-shadow-sm br-transition hover:br-scale-105 hover:br-bg-emerald-500'
												onClick={handleCopyLink}
												aria-label='Copy Trello card link'
												title='Copy link'>
												{copiedLink ? (
													<Check size={16} />
												) : (
													<Copy size={16} />
												)}
											</button>
										</div>
									)}
								</div>
								<button
									type='button'
									className={`br-grid br-h-8 br-w-8 br-shrink-0 br-place-items-center br-rounded-xl br-transition ${status.type === "success" ? "br-text-emerald-700 hover:br-bg-emerald-100" : "br-text-rose-700 hover:br-bg-rose-100"}`}
									onClick={() => setStatus(null)}
									aria-label='Dismiss notification'
									title='Dismiss'>
									<X size={16} />
								</button>
							</div>
						)}
						<div className='br-pointer-events-auto br-rounded-[28px] br-border br-border-slate-100 br-bg-white br-p-2.5 br-shadow-[0_-10px_28px_rgba(15,23,42,0.10),0_24px_80px_rgba(15,23,42,0.30)]'>
							<div className='br-flex br-items-center br-gap-2'>
								<button
									className='br-flex br-min-w-0 br-flex-1 br-items-center br-justify-center br-gap-2 br-rounded-[18px] br-bg-slate-900 br-px-5 br-py-4 br-font-bold br-text-white br-shadow-sm br-transition hover:br-bg-slate-800 disabled:br-cursor-not-allowed disabled:br-opacity-60'
									disabled={
										submitting ||
										!selectedList ||
										!trelloMember
									}
									onClick={handleSubmit}>
									{submitting ? (
										<Loader2
											className='br-animate-spin'
											size={20}
										/>
									) : (
										<Send size={20} />
									)}
									{submitting
										? "Sending to Trello..."
										: "Send to Trello"}
								</button>
								<button
									type='button'
									className={`br-grid br-h-[56px] br-w-[56px] br-shrink-0 br-place-items-center br-rounded-[22px] br-border br-shadow-sm br-transition hover:br-border-slate-900 hover:br-bg-slate-900 hover:br-text-white ${showHistory ? "br-border-slate-900 br-bg-slate-900 br-text-white" : "br-border-slate-300 br-bg-white br-text-slate-700"}`}
									onClick={toggleHistory}
									aria-label='Open report history'
									title='Report history'>
									<History size={20} />
								</button>
							</div>
						</div>
					</div>
				)}
			</section>
		</div>
	);
}
