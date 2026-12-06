#!/usr/bin/env python3
"""YOLO detect / segment / classify training entry for JD Vision Annotation."""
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

# 归一化后的曲线字段（控制面 / 前端约定；按 task 取子集）
HISTORY_KEYS = (
    "box_loss",
    "cls_loss",
    "dfl_loss",
    "seg_loss",
    "map50",
    "map50_95",
    "mask_map50",
    "mask_map50_95",
    "precision",
    "recall",
    "loss",
    "accuracy",
    "top1",
    "top5",
    "lr",
)

DETECT_KEYS = ("box_loss", "cls_loss", "dfl_loss", "map50", "map50_95", "precision", "recall", "lr")
SEGMENT_KEYS = (
    "box_loss",
    "cls_loss",
    "dfl_loss",
    "seg_loss",
    "map50",
    "map50_95",
    "mask_map50",
    "mask_map50_95",
    "precision",
    "recall",
    "lr",
)
CLASSIFY_KEYS = ("loss", "cls_loss", "accuracy", "top1", "top5", "lr")


def history_keys_for_task(task: str) -> tuple[str, ...]:
    t = (task or "detect").lower()
    if t == "segment":
        return SEGMENT_KEYS
    if t == "classify":
        return CLASSIFY_KEYS
    return DETECT_KEYS


def is_rank0() -> bool:
    """DDP 下仅 rank0 写 status / metrics，避免多进程抢 replace。"""
    for key in ("RANK", "LOCAL_RANK"):
        raw = os.environ.get(key)
        if raw is None or raw == "":
            continue
        try:
            return int(raw) == 0
        except ValueError:
            continue
    return True


def write_status(job_dir: Path, payload: dict) -> None:
    """原子写 status.json；tmp 带 pid，DDP 多进程也不会撞同一个 .tmp。"""
    job_dir.mkdir(parents=True, exist_ok=True)
    path = job_dir / "status.json"
    tmp = job_dir / f"status.json.{os.getpid()}.tmp"
    data = dict(payload)
    data["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    text = json.dumps(data, ensure_ascii=False, indent=2)
    last_err: Exception | None = None
    for _ in range(5):
        try:
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, path)
            return
        except FileNotFoundError as exc:
            # 并发 replace / 目录被清时重试
            last_err = exc
            time.sleep(0.05)
        except OSError as exc:
            last_err = exc
            time.sleep(0.05)
        finally:
            try:
                if tmp.exists():
                    tmp.unlink()
            except OSError:
                pass
    if last_err is not None:
        print(f"[status] write failed after retries: {last_err}", flush=True)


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
        "seg_loss": ("train/seg_loss", "seg_loss", "train/seg"),
        "map50": ("metrics/mAP50(B)", "metrics/mAP50", "mAP50", "map50"),
        "map50_95": ("metrics/mAP50-95(B)", "metrics/mAP50-95", "mAP50-95", "map50_95"),
        "mask_map50": ("metrics/mAP50(M)", "metrics/mAP50(M)", "mask_map50"),
        "mask_map50_95": ("metrics/mAP50-95(M)", "mask_map50_95"),
        "precision": ("metrics/precision(B)", "metrics/precision", "precision"),
        "recall": ("metrics/recall(B)", "metrics/recall", "recall"),
        "loss": ("train/loss", "loss"),
        "accuracy": ("metrics/accuracy_top1", "metrics/accuracy", "accuracy", "top1"),
        "top1": ("metrics/accuracy_top1", "metrics/top1", "top1"),
        "top5": ("metrics/accuracy_top5", "metrics/top5", "top5"),
        "lr": ("lr/pg0", "lr", "train/lr"),
    }
    for dst, keys in mapping.items():
        v = _pick(raw, *keys)
        if v is not None:
            out[dst] = round(v, 6)
    # 分类：accuracy 与 top1 互通
    if "accuracy" not in out and "top1" in out:
        out["accuracy"] = out["top1"]
    if "top1" not in out and "accuracy" in out:
        out["top1"] = out["accuracy"]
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
                    "seg_loss": ("train/seg_loss", "seg_loss"),
                    "map50": ("metrics/mAP50(B)", "mAP50"),
                    "map50_95": ("metrics/mAP50-95(B)", "mAP50-95"),
                    "mask_map50": ("metrics/mAP50(M)", "mask_map50"),
                    "mask_map50_95": ("metrics/mAP50-95(M)", "mask_map50_95"),
                    "precision": ("metrics/precision(B)", "precision"),
                    "recall": ("metrics/recall(B)", "recall"),
                    "loss": ("train/loss", "loss"),
                    "accuracy": ("metrics/accuracy_top1", "accuracy", "top1"),
                    "top1": ("metrics/accuracy_top1", "top1"),
                    "top5": ("metrics/accuracy_top5", "top5"),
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


def resolve_train_devices(
    explicit: str | None = None, gpu_count: int = 1
) -> tuple[int | str, str]:
    """
    强制使用 NVIDIA GPU（禁止 cpu）。
    auto + gpu_count：按空闲显存从大到小选 N 张卡。
    返回 (Ultralytics device, 展示用标签)，单卡为 int，多卡为 "0,1,2"。
    """
    wanted = (explicit or "auto").strip().lower()
    need = max(1, int(gpu_count or 1))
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
        f"cuda.is_available={torch.cuda.is_available()} device_count={n} gpu_count={need}",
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
    if need > n:
        raise RuntimeError(f"请求 {need} 张 GPU，但本机仅检测到 {n} 张")

    ranked: list[tuple[int, int]] = []  # (free_bytes, index)
    for i in range(n):
        free = _gpu_free_bytes(i)
        name = torch.cuda.get_device_name(i)
        free_gb = (free / (1024**3)) if free is not None else float("nan")
        print(f"[device] gpu{i}: {name} free≈{free_gb:.1f} GiB", flush=True)
        ranked.append((free if free is not None else -1, i))

    picked: list[int] = []
    if wanted not in ("", "auto", "cuda"):
        # 显式：0 / cuda:1 / 0,1,2
        raw = wanted.replace("cuda:", "")
        parts = [p.strip() for p in raw.split(",") if p.strip() != ""]
        if parts and all(p.isdigit() for p in parts):
            picked = [int(p) for p in parts]
            for idx in picked:
                if idx < 0 or idx >= n:
                    raise RuntimeError(f"无效 GPU 索引 {idx}，本机仅 {n} 张卡")
            if len(picked) < need:
                # 显式列表不足时用空闲卡补齐
                rest = [i for _, i in sorted(ranked, reverse=True) if i not in picked]
                picked.extend(rest[: need - len(picked)])
            picked = picked[:need]
        else:
            print(f"[device] ignore requested device={explicit!r}, auto-select", flush=True)

    if not picked:
        ranked.sort(key=lambda x: x[0], reverse=True)
        picked = [i for _, i in ranked[:need]]

    if picked and ranked:
        free_map = {i: f for f, i in ranked}
        for idx in picked:
            fr = free_map.get(idx, -1)
            if fr >= 0 and fr < 2 * (1024**3):
                print(
                    f"[device] WARNING: 选中的 gpu{idx} 空闲显存 < 2GiB，可能 OOM 或极慢",
                    flush=True,
                )

    for idx in picked:
        try:
            name = torch.cuda.get_device_name(idx)
            x = torch.zeros(1, device=f"cuda:{idx}")
            y = x + 1
            torch.cuda.synchronize()
            del x, y
            total = torch.cuda.get_device_properties(idx).total_memory / (1024**3)
            print(f"[device] ready cuda:{idx} ({name}, {total:.1f} GiB total)", flush=True)
        except Exception as exc:
            raise RuntimeError(f"CUDA 设备自检失败（cuda:{idx}）：{exc}") from exc

    label = "cuda:" + ",".join(str(i) for i in picked)
    print(f"[device] using {label} amp=on", flush=True)
    if len(picked) == 1:
        return picked[0], label
    return ",".join(str(i) for i in picked), label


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
    parser = argparse.ArgumentParser(description="JD Vision YOLO detect/segment/classify train")
    parser.add_argument("--job-id", required=True)
    parser.add_argument("--data-dir", required=True, help="relative to AItrain or absolute")
    parser.add_argument(
        "--task",
        default="detect",
        choices=("detect", "segment", "classify"),
        help="Ultralytics task",
    )
    parser.add_argument("--model", default="yolo11n.pt")
    parser.add_argument("--epochs", type=int, default=500)
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument(
        "--device",
        default="auto",
        help="auto=按空闲显存选卡；也可传 0 或 0,1,2",
    )
    parser.add_argument(
        "--gpu-count",
        type=int,
        default=1,
        help="使用几张 GPU（auto 时按空闲显存选 N 张；多卡走 DDP）",
    )
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--patience", type=int, default=50, help="early stop patience (0=disable)")
    args = parser.parse_args()

    # 重定向到 train.log 时禁用 tqdm 行内刷新，避免控制面日志变成进度条墙
    if not sys.stdout.isatty():
        os.environ.setdefault("TQDM_DISABLE", "1")

    job_id = str(args.job_id)
    task = str(args.task or "detect").lower()
    task_keys = history_keys_for_task(task)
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
            "task": task,
            "epoch": 0,
            "epochs": args.epochs,
            "message": "starting",
            "metrics": {},
            "history": [],
        },
    )

    try:
        device, device_label = resolve_train_devices(args.device, args.gpu_count)
        from ultralytics import YOLO

        model = YOLO(args.model)

        # detect/segment 用 data.yaml；classify 用含 train/val 的数据根目录
        if task == "classify":
            data_arg: str | Path = data_dir
            if not (data_dir / "train").is_dir():
                raise FileNotFoundError(f"classify 数据缺少 train/ 目录: {data_dir}")
        else:
            data_arg = ensure_data_yaml(data_dir)

        def on_fit_epoch_end(trainer):  # type: ignore[no-untyped-def]
            """每个 epoch 训练+验证结束后回调。DDP 仅 rank0 写盘。"""
            if not is_rank0():
                return
            epoch = int(getattr(trainer, "epoch", 0)) + 1
            metrics = collect_epoch_metrics(trainer)
            filtered = {k: metrics[k] for k in task_keys if k in metrics}
            point: dict[str, float | int] = {"epoch": epoch, **filtered}
            if history and int(history[-1].get("epoch", -1)) == epoch:
                history[-1] = point
            else:
                history.append(point)
            try:
                with (job_dir / "metrics.jsonl").open("a", encoding="utf-8") as f:
                    f.write(json.dumps(point, ensure_ascii=False) + "\n")
            except Exception:
                pass
            msg_bits = [f"epoch {epoch}/{args.epochs}", f"task={task}"]
            if "map50" in filtered:
                msg_bits.append(f"mAP50={filtered['map50']:.4f}")
            if "mask_map50" in filtered:
                msg_bits.append(f"mask_mAP50={filtered['mask_map50']:.4f}")
            if "accuracy" in filtered:
                msg_bits.append(f"acc={filtered['accuracy']:.4f}")
            elif "top1" in filtered:
                msg_bits.append(f"top1={filtered['top1']:.4f}")
            if "box_loss" in filtered:
                msg_bits.append(f"box={filtered['box_loss']:.4f}")
            if "loss" in filtered:
                msg_bits.append(f"loss={filtered['loss']:.4f}")
            write_status(
                job_dir,
                {
                    "status": "running",
                    "jobId": job_id,
                    "task": task,
                    "epoch": epoch,
                    "epochs": args.epochs,
                    "device": device_label,
                    "gpuCount": max(1, int(args.gpu_count or 1)),
                    "metrics": filtered,
                    "history": history[-300:],
                    "message": " · ".join(msg_bits),
                },
            )

        # 仅挂 fit_epoch_end：train_epoch_end 在验证前触发且 DDP 会双写
        model.add_callback("on_fit_epoch_end", on_fit_epoch_end)

        workers = max(0, int(args.workers))
        if workers == 4:
            cpu_n = os.cpu_count() or 4
            workers = max(2, min(8, cpu_n // 2))
        cache_mode = pick_cache_mode(data_dir)

        write_status(
            job_dir,
            {
                "status": "running",
                "jobId": job_id,
                "task": task,
                "epoch": 0,
                "epochs": args.epochs,
                "device": device_label,
                "gpuCount": max(1, int(args.gpu_count or 1)),
                "message": (
                    f"training {task} on {device_label} · batch={args.batch} · workers={workers}"
                ),
                "metrics": {},
                "history": [],
            },
        )

        print(
            f"[train] task={task} model={args.model} epochs={args.epochs} imgsz={args.imgsz} "
            f"batch={args.batch} workers={workers} cache={cache_mode} device={device_label}",
            flush=True,
        )

        train_kwargs: dict[str, Any] = {
            "data": str(data_arg),
            "epochs": args.epochs,
            "imgsz": args.imgsz,
            "batch": args.batch,
            "device": device,
            "workers": workers,
            "patience": args.patience,
            "project": str(run_dir),
            "name": "exp",
            "exist_ok": True,
            "amp": True,
            "plots": False,
            "cache": cache_mode,
        }
        # 显式 task，避免仅靠权重文件名推断失败
        try:
            results = model.train(**train_kwargs, task=task)
        except TypeError:
            results = model.train(**train_kwargs)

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
                "task": task,
                "epoch": int(last.get("epoch") or args.epochs),
                "epochs": args.epochs,
                "metrics": {k: last[k] for k in task_keys if k in last},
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
                "task": task,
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
