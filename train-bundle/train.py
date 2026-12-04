#!/usr/bin/env python3
"""YOLO detect training entry for JD Vision Annotation control plane."""
from __future__ import annotations

import argparse
import csv
import json
import os
import sys
import time
import traceback
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parent

# 归一化后的曲线字段（控制面 / 前端约定）
HISTORY_KEYS = (
    "box_loss",
    "cls_loss",
    "dfl_loss",
    "map50",
    "map50_95",
    "precision",
    "recall",
    "lr",
)


def write_status(job_dir: Path, payload: dict) -> None:
    job_dir.mkdir(parents=True, exist_ok=True)
    path = job_dir / "status.json"
    tmp = job_dir / "status.json.tmp"
    data = dict(payload)
    data["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _to_float(v: Any) -> float | None:
    try:
        if v is None:
            return None
        if hasattr(v, "item"):
            v = v.item()
        x = float(v)
        if x != x:  # NaN
            return None
        return x
    except Exception:
        return None


def _pick(raw: dict, *keys: str) -> float | None:
    for k in keys:
        if k in raw:
            f = _to_float(raw[k])
            if f is not None:
                return f
    # 模糊匹配：key 后缀 / 包含
    lower_map = {str(k).lower(): v for k, v in raw.items()}
    for k in keys:
        kl = k.lower()
        if kl in lower_map:
            f = _to_float(lower_map[kl])
            if f is not None:
                return f
        for rk, rv in lower_map.items():
            if kl in rk or rk.endswith(kl):
                f = _to_float(rv)
                if f is not None:
                    return f
    return None


def collect_epoch_metrics(trainer: Any) -> dict[str, float]:
    """从 Ultralytics trainer 抽取本 epoch 关键指标。"""
    raw: dict[str, Any] = {}

    # 验证指标
    m = getattr(trainer, "metrics", None)
    if m is not None:
        if hasattr(m, "results_dict"):
            try:
                raw.update(dict(m.results_dict))
            except Exception:
                pass
        elif isinstance(m, dict):
            raw.update(m)

    # 训练 loss（tloss 常为 box/cls/dfl）
    tloss = getattr(trainer, "tloss", None)
    loss_names = list(getattr(trainer, "loss_names", ()) or ("box_loss", "cls_loss", "dfl_loss"))
    try:
        if tloss is not None:
            if hasattr(tloss, "tolist"):
                vals = tloss.tolist()
            elif hasattr(tloss, "detach"):
                vals = tloss.detach().cpu().flatten().tolist()
            else:
                vals = list(tloss)  # type: ignore[arg-type]
            for i, name in enumerate(loss_names):
                if i < len(vals):
                    raw[f"train/{name}"] = vals[i]
                    raw[name] = vals[i]
    except Exception:
        pass

    # 学习率
    try:
        opt = getattr(trainer, "optimizer", None)
        if opt is not None and opt.param_groups:
            raw["lr"] = opt.param_groups[0].get("lr")
    except Exception:
        pass

    out: dict[str, float] = {}
    mapping = {
        "box_loss": ("train/box_loss", "box_loss", "train/box"),
        "cls_loss": ("train/cls_loss", "cls_loss", "train/cls"),
        "dfl_loss": ("train/dfl_loss", "dfl_loss", "train/dfl"),
        "map50": ("metrics/mAP50(B)", "metrics/mAP50", "mAP50", "map50"),
        "map50_95": ("metrics/mAP50-95(B)", "metrics/mAP50-95", "mAP50-95", "map50_95"),
        "precision": ("metrics/precision(B)", "metrics/precision", "precision"),
        "recall": ("metrics/recall(B)", "metrics/recall", "recall"),
        "lr": ("lr/pg0", "lr", "train/lr"),
    }
    for dst, keys in mapping.items():
        v = _pick(raw, *keys)
        if v is not None:
            out[dst] = round(v, 6)
    return out


def read_results_csv(csv_path: Path) -> list[dict[str, float | int]]:
    """Ultralytics results.csv → history（收尾补全用）。"""
    if not csv_path.is_file():
        return []
    rows: list[dict[str, float | int]] = []
    try:
        with csv_path.open("r", encoding="utf-8", newline="") as f:
            reader = csv.DictReader(f)
            for row in reader:
                cleaned = {k.strip(): v for k, v in row.items() if k}
                epoch = _to_float(cleaned.get("epoch"))
                point: dict[str, float | int] = {
                    "epoch": int(epoch) if epoch is not None else len(rows) + 1
                }
                raw = {f"csv/{k}": v for k, v in cleaned.items()}
                # 常见列名
                alias = {
                    "box_loss": ("train/box_loss", "box_loss"),
                    "cls_loss": ("train/cls_loss", "cls_loss"),
                    "dfl_loss": ("train/dfl_loss", "dfl_loss"),
                    "map50": ("metrics/mAP50(B)", "mAP50"),
                    "map50_95": ("metrics/mAP50-95(B)", "mAP50-95"),
                    "precision": ("metrics/precision(B)", "precision"),
                    "recall": ("metrics/recall(B)", "recall"),
                    "lr": ("lr/pg0", "lr"),
                }
                # DictReader 列本身
                for k, v in cleaned.items():
                    raw[k] = v
                for dst, keys in alias.items():
                    v = _pick(raw, *keys, *tuple(cleaned.keys()))
                    # 再按列名包含匹配
                    if v is None:
                        for ck, cv in cleaned.items():
                            ckl = ck.lower().replace(" ", "")
                            if dst == "box_loss" and "box" in ckl and "loss" in ckl:
                                v = _to_float(cv)
                            elif dst == "cls_loss" and "cls" in ckl and "loss" in ckl:
                                v = _to_float(cv)
                            elif dst == "dfl_loss" and "dfl" in ckl:
                                v = _to_float(cv)
                            elif dst == "map50_95" and ("map50-95" in ckl or "map5095" in ckl):
                                v = _to_float(cv)
                            elif dst == "map50" and "map50" in ckl and "95" not in ckl:
                                v = _to_float(cv)
                            elif dst == "precision" and "precision" in ckl:
                                v = _to_float(cv)
                            elif dst == "recall" and "recall" in ckl:
                                v = _to_float(cv)
                            elif dst == "lr" and ckl.startswith("lr"):
                                v = _to_float(cv)
                            if v is not None:
                                break
                    if v is not None:
                        point[dst] = round(v, 6)
                rows.append(point)
    except Exception:
        return rows
    return rows


def ensure_data_yaml(data_dir: Path) -> Path:
    yaml_path = data_dir / "data.yaml"
    if yaml_path.exists():
        text = yaml_path.read_text(encoding="utf-8")
        lines = []
        for ln in text.splitlines():
            if ln.startswith("path:"):
                lines.append(f"path: {data_dir.resolve()}")
            else:
                lines.append(ln)
        yaml_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return yaml_path

    classes_file = data_dir / "classes.txt"
    names: list[str] = []
    if classes_file.exists():
        names = [ln.strip() for ln in classes_file.read_text(encoding="utf-8").splitlines() if ln.strip()]

    split_train = data_dir / "images" / "train"
    split_val = data_dir / "images" / "val"
    flat_images = data_dir / "images"
    if split_train.is_dir() and split_val.is_dir():
        train_rel, val_rel = "images/train", "images/val"
        images = split_train
    else:
        train_rel = val_rel = "images"
        images = flat_images

    labels = data_dir / "labels"
    content = [
        f"path: {data_dir.resolve()}",
        f"train: {train_rel}",
        f"val: {val_rel}",
        f"nc: {len(names) or 1}",
        "names:",
    ]
    if names:
        for i, n in enumerate(names):
            content.append(f"  {i}: {n}")
    else:
        content.append("  0: object")
    if not images.exists():
        raise FileNotFoundError(f"missing images dir: {images}")
    if not labels.exists():
        labels.mkdir(parents=True, exist_ok=True)
    yaml_path.write_text("\n".join(content) + "\n", encoding="utf-8")
    return yaml_path


def _gpu_free_bytes(index: int) -> int | None:
    """尽量用 NVML 读空闲显存；失败则返回 None。"""
    try:
        import pynvml  # type: ignore

        pynvml.nvmlInit()
        try:
            h = pynvml.nvmlDeviceGetHandleByIndex(index)
            info = pynvml.nvmlDeviceGetMemoryInfo(h)
            return int(info.free)
        finally:
            try:
                pynvml.nvmlShutdown()
            except Exception:
                pass
    except Exception:
        pass
    # 退化：用 torch 已分配估算（不准，但比固定 0 号强一点）
    try:
        import torch

        free, _total = torch.cuda.mem_get_info(index)
        return int(free)
    except Exception:
        return None


def resolve_train_device(explicit: str | None = None) -> int:
    """
    强制使用 NVIDIA GPU（禁止 cpu）。
    auto：选当前空闲显存最大的一张卡（避免写死 0 号被占满时又慢又 OOM）。
    返回 Ultralytics device 索引（int）。
    """
    wanted = (explicit or "auto").strip().lower()
    if wanted in ("cpu", "mps"):
        raise RuntimeError(
            f"本平台禁止使用 {wanted} 训练，必须使用 NVIDIA GPU。"
            "请检查训练机 CUDA / GPU 版 PyTorch。"
        )

    try:
        import torch
    except Exception as exc:
        raise RuntimeError(f"无法 import torch：{exc}") from exc

    cuda_build = getattr(torch.version, "cuda", None)
    n = torch.cuda.device_count() if torch.cuda.is_available() else 0
    print(
        f"[device] torch={torch.__version__} cuda_build={cuda_build} "
        f"cuda.is_available={torch.cuda.is_available()} device_count={n}",
        flush=True,
    )

    if cuda_build is None:
        raise RuntimeError(
            "当前环境是 CPU 版 PyTorch（torch.version.cuda=None）。"
            "pip 默认 ultralytics 常会装到 CPU 轮子，训练会极慢。"
            "请在训练机执行例如：\n"
            "  .venv/bin/pip install --upgrade torch torchvision "
            "--index-url https://download.pytorch.org/whl/cu124\n"
            "  .venv/bin/pip install -U ultralytics"
        )

    if not torch.cuda.is_available() or n < 1:
        raise RuntimeError(
            "未检测到可用 NVIDIA GPU（torch.cuda.is_available()=False）。"
            "请确认驱动、nvidia-smi，以及容器/节点已挂载 GPU。"
        )

    idx: int | None = None
    if wanted not in ("", "auto", "cuda"):
        # 允许 cuda:1 / 1
        w = wanted.replace("cuda:", "")
        if w.isdigit():
            idx = int(w)
            if idx < 0 or idx >= n:
                raise RuntimeError(f"无效 GPU 索引 {idx}，本机仅 {n} 张卡")
        else:
            print(f"[device] ignore requested device={explicit!r}, auto-select", flush=True)

    if idx is None:
        # 选空闲显存最大的卡；读不到显存则退回 0
        best_i = 0
        best_free = -1
        for i in range(n):
            free = _gpu_free_bytes(i)
            name = torch.cuda.get_device_name(i)
            free_gb = (free / (1024**3)) if free is not None else float("nan")
            print(f"[device] gpu{i}: {name} free≈{free_gb:.1f} GiB", flush=True)
            if free is not None and free > best_free:
                best_free = free
                best_i = i
        idx = best_i
        if best_free >= 0 and best_free < 2 * (1024**3):
            print(
                f"[device] WARNING: 选中的 gpu{idx} 空闲显存 < 2GiB，可能 OOM 或极慢",
                flush=True,
            )

    try:
        name = torch.cuda.get_device_name(idx)
        x = torch.zeros(1, device=f"cuda:{idx}")
        y = x + 1
        torch.cuda.synchronize()
        del x, y
        total = torch.cuda.get_device_properties(idx).total_memory / (1024**3)
        print(f"[device] using cuda:{idx} ({name}, {total:.1f} GiB total) amp=on", flush=True)
    except Exception as exc:
        raise RuntimeError(f"CUDA 设备自检失败（cuda:{idx}）：{exc}") from exc

    return idx


def pick_cache_mode(data_dir: Path) -> bool | str:
    """数据已在 /dev/shm 时不必再整集 cache 占双倍内存；否则允许 disk cache 加速二次 epoch。"""
    try:
        resolved = str(data_dir.resolve())
    except Exception:
        resolved = str(data_dir)
    if resolved.startswith("/dev/shm") or "/shm/" in resolved:
        return False
    return "disk"


def main() -> int:
    parser = argparse.ArgumentParser(description="JD Vision YOLO detect train")
    parser.add_argument("--job-id", required=True)
    parser.add_argument("--data-dir", required=True, help="relative to AItrain or absolute")
    parser.add_argument("--model", default="yolo11n.pt")
    parser.add_argument("--epochs", type=int, default=100)
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument(
        "--device",
        default="auto",
        help="auto=脚本自动选 GPU0；一般勿传，由控制面省略",
    )
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--patience", type=int, default=50, help="early stop patience (0=disable)")
    args = parser.parse_args()

    # 重定向到 train.log 时禁用 tqdm 行内刷新，避免控制面日志变成进度条墙
    if not sys.stdout.isatty():
        os.environ.setdefault("TQDM_DISABLE", "1")

    job_id = str(args.job_id)
    data_dir = Path(args.data_dir)
    if not data_dir.is_absolute():
        data_dir = (ROOT / data_dir).resolve()
    job_dir = ROOT / "jobs" / job_id
    run_dir = ROOT / "runs" / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    run_dir.mkdir(parents=True, exist_ok=True)

    history: list[dict[str, float | int]] = []

    (job_dir / "pid").write_text(str(os.getpid()), encoding="utf-8")
    write_status(
        job_dir,
        {
            "status": "running",
            "jobId": job_id,
            "epoch": 0,
            "epochs": args.epochs,
            "message": "starting",
            "metrics": {},
            "history": [],
        },
    )

    try:
        yaml_path = ensure_data_yaml(data_dir)
        device = resolve_train_device(args.device)
        from ultralytics import YOLO

        model = YOLO(args.model)

        def on_fit_epoch_end(trainer):  # type: ignore[no-untyped-def]
            """每个 epoch 训练+验证结束后回调（含 loss / mAP）。"""
            epoch = int(getattr(trainer, "epoch", 0)) + 1
            metrics = collect_epoch_metrics(trainer)
            point: dict[str, float | int] = {"epoch": epoch, **metrics}
            # 同 epoch 覆盖；否则追加
            if history and int(history[-1].get("epoch", -1)) == epoch:
                history[-1] = point
            else:
                history.append(point)
            # 落盘 jsonl 便于排查
            try:
                with (job_dir / "metrics.jsonl").open("a", encoding="utf-8") as f:
                    f.write(json.dumps(point, ensure_ascii=False) + "\n")
            except Exception:
                pass
            write_status(
                job_dir,
                {
                    "status": "running",
                    "jobId": job_id,
                    "epoch": epoch,
                    "epochs": args.epochs,
                    "device": f"cuda:{device}",
                    "metrics": metrics,
                    "history": history[-300:],
                    "message": (
                        f"epoch {epoch}/{args.epochs}"
                        + (f" · mAP50={metrics['map50']:.4f}" if "map50" in metrics else "")
                        + (f" · box={metrics['box_loss']:.4f}" if "box_loss" in metrics else "")
                    ),
                },
            )

        model.add_callback("on_fit_epoch_end", on_fit_epoch_end)
        # 兼容旧版本仅有 on_train_epoch_end
        model.add_callback("on_train_epoch_end", on_fit_epoch_end)

        workers = max(0, int(args.workers))
        # GPU 训练时 workers=0 会让主进程读图，卡算力；至少给到 2（除非用户显式 0）
        if workers == 4:
            # 默认值：按 CPU 核数略调，避免过少喂不饱 GPU
            cpu_n = os.cpu_count() or 4
            workers = max(2, min(8, cpu_n // 2))
        cache_mode = pick_cache_mode(data_dir)

        write_status(
            job_dir,
            {
                "status": "running",
                "jobId": job_id,
                "epoch": 0,
                "epochs": args.epochs,
                "device": f"cuda:{device}",
                "message": f"training on cuda:{device} · batch={args.batch} · workers={workers}",
                "metrics": {},
                "history": [],
            },
        )

        print(
            f"[train] model={args.model} epochs={args.epochs} imgsz={args.imgsz} "
            f"batch={args.batch} workers={workers} cache={cache_mode} device=cuda:{device}",
            flush=True,
        )

        results = model.train(
            data=str(yaml_path),
            epochs=args.epochs,
            imgsz=args.imgsz,
            batch=args.batch,
            device=device,
            workers=workers,
            patience=args.patience,
            project=str(run_dir),
            name="exp",
            exist_ok=True,
            amp=True,
            plots=False,
            cache=cache_mode,
        )

        save_dir = Path(getattr(results, "save_dir", run_dir / "exp"))
        csv_hist = read_results_csv(save_dir / "results.csv")
        if len(csv_hist) >= len(history):
            history = csv_hist

        best = save_dir / "weights" / "best.pt"
        if not best.exists():
            best = save_dir / "weights" / "last.pt"

        last = history[-1] if history else {}
        write_status(
            job_dir,
            {
                "status": "succeeded",
                "jobId": job_id,
                "epoch": int(last.get("epoch") or args.epochs),
                "epochs": args.epochs,
                "metrics": {k: last[k] for k in HISTORY_KEYS if k in last},
                "history": history[-300:],
                "bestWeights": str(best) if best.exists() else None,
                "message": "done",
                "saveDir": str(save_dir),
            },
        )
        return 0
    except Exception as exc:
        write_status(
            job_dir,
            {
                "status": "failed",
                "jobId": job_id,
                "message": str(exc),
                "traceback": traceback.format_exc()[-4000:],
                "history": history[-300:],
                "metrics": history[-1] if history else {},
            },
        )
        print(traceback.format_exc(), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
