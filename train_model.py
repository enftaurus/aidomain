"""
train_model.py
---------------
Trains two RandomForest classifiers on telemetry_dataset.csv:
  1) fault_type  (UNKNOWN / IMBALANCE / MISALIGNMENT / BEARING_FAULT / LOOSENESS / OVERHANG)
  2) condition   (NORMAL / DEGRADED / WARNING / CRITICAL)

Features used:
  rpm, temperature, accel_x, accel_y, accel_z,
  vibration_rms, kurtosis, crest_factor, dominant_frequency, harmonic_ratio
"""
import argparse
import json
import os

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import classification_report, confusion_matrix, accuracy_score
from sklearn.model_selection import train_test_split
from sklearn.preprocessing import LabelEncoder

FEATURES = [
    "rpm", "temperature", "accel_x", "accel_y", "accel_z",
    "vibration_rms", "kurtosis", "crest_factor",
    "dominant_frequency", "harmonic_ratio",
]


def generate_synthetic_dataset(num_samples=2500, filename="telemetry_dataset.csv"):
    """Generate realistic telemetry training dataset if missing."""
    np.random.seed(42)

    fault_types = ["NORMAL", "MISALIGNMENT", "IMBALANCE", "BEARING_FAULT", "LOOSENESS", "OVERHANG"]
    data = []

    for _ in range(num_samples):
        ft = np.random.choice(fault_types, p=[0.3, 0.15, 0.15, 0.15, 0.12, 0.13])

        if ft == "NORMAL":
            rpm = np.random.normal(1485, 10)
            temp = np.random.normal(52, 3)
            ax = np.random.normal(0.02, 0.01)
            ay = np.random.normal(0.02, 0.01)
            az = np.random.normal(0.98, 0.02)
            rms = np.random.normal(1.6, 0.2)
            kurt = np.random.normal(3.1, 0.3)
            crest = np.random.normal(2.7, 0.2)
            dom_freq = np.random.normal(24.8, 0.5)
            harmonic = np.random.normal(0.12, 0.03)
            cond = "NORMAL"
            fault_label = "UNKNOWN"

        elif ft == "MISALIGNMENT":
            rpm = np.random.normal(1460, 15)
            temp = np.random.normal(68, 5)
            ax = np.random.normal(0.45, 0.08)
            ay = np.random.normal(0.52, 0.09)
            az = np.random.normal(1.35, 0.12)
            rms = np.random.normal(3.8, 0.5)
            kurt = np.random.normal(4.8, 0.6)
            crest = np.random.normal(3.6, 0.4)
            dom_freq = np.random.normal(49.5, 1.0) # 2X RPM harmonic
            harmonic = np.random.normal(0.55, 0.08)
            cond = "WARNING" if rms < 4.2 else "CRITICAL"
            fault_label = "MISALIGNMENT"

        elif ft == "IMBALANCE":
            rpm = np.random.normal(1440, 20)
            temp = np.random.normal(64, 4)
            ax = np.random.normal(0.78, 0.12)
            ay = np.random.normal(0.12, 0.04)
            az = np.random.normal(1.10, 0.08)
            rms = np.random.normal(4.2, 0.6)
            kurt = np.random.normal(3.8, 0.4)
            crest = np.random.normal(3.2, 0.3)
            dom_freq = np.random.normal(24.2, 0.4) # 1X RPM 
            harmonic = np.random.normal(0.25, 0.05)
            cond = "WARNING" if rms < 4.0 else "CRITICAL"
            fault_label = "IMBALANCE"

        elif ft == "BEARING_FAULT":
            rpm = np.random.normal(1475, 12)
            temp = np.random.normal(74, 6)
            ax = np.random.normal(0.35, 0.07)
            ay = np.random.normal(0.40, 0.08)
            az = np.random.normal(1.65, 0.18)
            rms = np.random.normal(4.5, 0.7)
            kurt = np.random.normal(8.2, 1.2) # High Kurtosis
            crest = np.random.normal(5.4, 0.8) # High Crest Factor
            dom_freq = np.random.normal(120.0, 15.0) # High BPFO / BPFI frequency
            harmonic = np.random.normal(0.72, 0.10)
            cond = "DEGRADED" if kurt < 6.0 else "CRITICAL"
            fault_label = "BEARING_FAULT"

        elif ft == "LOOSENESS":
            rpm = np.random.normal(1430, 25)
            temp = np.random.normal(61, 4)
            ax = np.random.normal(0.62, 0.10)
            ay = np.random.normal(0.68, 0.11)
            az = np.random.normal(1.40, 0.15)
            rms = np.random.normal(3.6, 0.4)
            kurt = np.random.normal(5.9, 0.7)
            crest = np.random.normal(4.1, 0.5)
            dom_freq = np.random.normal(73.5, 2.0) # Multiple harmonics
            harmonic = np.random.normal(0.85, 0.09)
            cond = "WARNING" if rms < 4.0 else "DEGRADED"
            fault_label = "LOOSENESS"

        else:  # OVERHANG
            rpm = np.random.normal(1450, 18)
            temp = np.random.normal(66, 5)
            ax = np.random.normal(0.55, 0.09)
            ay = np.random.normal(0.30, 0.06)
            az = np.random.normal(1.25, 0.12)
            rms = np.random.normal(3.9, 0.5)
            kurt = np.random.normal(4.4, 0.5)
            crest = np.random.normal(3.8, 0.4)
            dom_freq = np.random.normal(12.2, 0.3) # Sub-harmonic
            harmonic = np.random.normal(0.40, 0.06)
            cond = "WARNING" if rms < 4.0 else "CRITICAL"
            fault_label = "OVERHANG"

        data.append({
            "rpm": max(0, rpm),
            "temperature": max(0, temp),
            "accel_x": ax,
            "accel_y": ay,
            "accel_z": az,
            "vibration_rms": max(0, rms),
            "kurtosis": max(0, kurt),
            "crest_factor": max(0, crest),
            "dominant_frequency": max(0, dom_freq),
            "harmonic_ratio": max(0, harmonic),
            "fault_type": fault_label,
            "condition": cond,
        })

    df = pd.DataFrame(data)
    df.to_csv(filename, index=False)
    print(f"Generated synthetic telemetry dataset with {len(df)} samples -> {filename}")
    return df


def train_one(df, target_col, out_dir, n_estimators=300):
    X = df[FEATURES].values
    y_raw = df[target_col].values

    le = LabelEncoder()
    y = le.fit_transform(y_raw)

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.2, random_state=42, stratify=y
    )

    clf = RandomForestClassifier(
        n_estimators=n_estimators,
        max_depth=None,
        min_samples_leaf=2,
        class_weight="balanced",
        n_jobs=-1,
        random_state=42,
    )
    clf.fit(X_train, y_train)

    y_pred = clf.predict(X_test)
    acc = accuracy_score(y_test, y_pred)
    print(f"\n=== {target_col} ===")
    print(f"Accuracy: {acc:.4f}")
    print(classification_report(y_test, y_pred, target_names=le.classes_))
    print("Confusion matrix (rows=true, cols=pred):")
    print(pd.DataFrame(
        confusion_matrix(y_test, y_pred),
        index=le.classes_, columns=le.classes_,
    ))

    importances = pd.Series(clf.feature_importances_, index=FEATURES).sort_values(ascending=False)
    print("\nFeature importances:")
    print(importances.to_string())

    os.makedirs(out_dir, exist_ok=True)
    joblib.dump({"model": clf, "label_encoder": le, "features": FEATURES},
                os.path.join(out_dir, f"{target_col}_model.joblib"))

    return acc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=str, default="telemetry_dataset.csv")
    ap.add_argument("--out_dir", type=str, default="models")
    args = ap.parse_args()

    if not os.path.exists(args.data):
        generate_synthetic_dataset(filename=args.data)

    df = pd.read_csv(args.data)

    acc_fault = train_one(df, "fault_type", args.out_dir)
    acc_cond = train_one(df, "condition", args.out_dir)

    with open(os.path.join(args.out_dir, "feature_columns.json"), "w") as f:
        json.dump({"features": FEATURES}, f, indent=2)

    # Copy fault_type_model.joblib to root if root fault_type_model.joblib exists or is needed
    joblib.dump({"model": train_one_clf(df, "fault_type")[0], "label_encoder": train_one_clf(df, "fault_type")[1], "features": FEATURES},
                "fault_type_model.joblib")

    print(f"\nSaved models to ./{args.out_dir}/ and fault_type_model.joblib")
    print(f"fault_type accuracy={acc_fault:.4f} | condition accuracy={acc_cond:.4f}")


def train_one_clf(df, target_col):
    X = df[FEATURES].values
    y_raw = df[target_col].values
    le = LabelEncoder()
    y = le.fit_transform(y_raw)
    clf = RandomForestClassifier(n_estimators=300, min_samples_leaf=2, class_weight="balanced", n_jobs=-1, random_state=42)
    clf.fit(X, y)
    return clf, le


if __name__ == "__main__":
    main()
