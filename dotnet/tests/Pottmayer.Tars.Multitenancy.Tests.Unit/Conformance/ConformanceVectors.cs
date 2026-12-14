using System.Text.Json;

namespace Pottmayer.Tars.Multitenancy.Tests.Unit.Conformance;

/// <summary>Reads a vector file from spec/conformance, copied next to the test assembly.</summary>
internal static class ConformanceVectors
{
    public static JsonElement Load(string file)
        => JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Conformance", file))).RootElement;

    /// <summary>One xUnit row per case of the named array, carried as raw JSON.</summary>
    public static TheoryData<string> Cases(string file, string array = "cases")
    {
        var data = new TheoryData<string>();
        foreach (var item in Load(file).GetProperty(array).EnumerateArray())
            data.Add(item.GetRawText());
        return data;
    }
}
