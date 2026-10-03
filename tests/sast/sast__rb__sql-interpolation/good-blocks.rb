class Doctor
  def binaries(names)
    names.select { |bn| File.exist? "/usr/bin/#{bn}" }
  end

  def reqs(formula, type)
    formula.requirements.select(&:"#{type}?")
  end

  def arel(fz, primary_key)
    fz.project(fz[:id]).where(fz["#{primary_key}_class".to_sym].eq(1))
  end
end
