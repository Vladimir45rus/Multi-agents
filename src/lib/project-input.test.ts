import { describe, expect, it } from "vitest";
import {
  autoSessionTitle,
  isDefaultSessionTitle,
  projectNameFromRoot,
  validateProjectName,
} from "@/lib/project-input";

describe("project name validation", () => {
  it("accepts normal names and trims spaces", () => {
    expect(validateProjectName("  tsar-podpiski  ")).toBe("tsar-podpiski");
    expect(validateProjectName("Мой проект")).toBe("Мой проект");
  });

  it("rejects path separators and reserved characters", () => {
    for (const bad of ["..", ".", "a/b", "a\\b", "a:b", "a*b", "a?b", "a|b", "a<b", 'a"b']) {
      expect(() => validateProjectName(bad)).toThrow();
    }
  });

  it("rejects too long names and empty strings", () => {
    expect(() => validateProjectName("x".repeat(81))).toThrow();
    expect(() => validateProjectName("   ")).toThrow();
  });
});

describe("project name from folder", () => {
  it("takes the last path segment", () => {
    expect(projectNameFromRoot("C:\\TsarProjects\\Gonec", "fallback")).toBe("Gonec");
    expect(projectNameFromRoot("/home/user/app/", "fallback")).toBe("app");
  });

  it("falls back when root is empty", () => {
    expect(projectNameFromRoot("", "Мой проект")).toBe("Мой проект");
  });
});

describe("session titles", () => {
  it("detects default titles", () => {
    expect(isDefaultSessionTitle("Основная")).toBe(true);
    expect(isDefaultSessionTitle("Новая сессия")).toBe(true);
    expect(isDefaultSessionTitle("Ветка про авторизацию")).toBe(false);
  });

  it("builds a title from the first user message", () => {
    expect(autoSessionTitle("  Сделай   лендинг  ")).toBe("Сделай лендинг");
    expect(autoSessionTitle("x".repeat(60))?.endsWith("…")).toBe(true);
    expect(autoSessionTitle("   ")).toBeNull();
  });
});
